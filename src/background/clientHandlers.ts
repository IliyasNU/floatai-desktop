import { PORT_NAME } from '../shared/constants';
import { AUTO_DELAYS_MS } from '../shared/constants';
import { ClientCommandSchema, type ClientCommand } from '../shared/messages';
import { diag, recordSample } from './diag';
import { isExcluded, setAuto } from './policy';
import { connections, type Conn } from './runtime';
import {
  broadcastAll,
  clearDialog,
  documentLeft,
  ensureReady,
  notice,
  pushState,
  retryTurn,
  setAutoEnabled,
  setAutoPaused,
  setWindowState,
  stopRequest,
  submitFollowup,
  submitQuote,
} from './service';
import { getSettings, saveSettings, saveUiPrefs } from './settingsStore';
import { loadUi } from './injection';

type Sender = chrome.runtime.MessageSender & { documentId?: string; documentLifecycle?: string; origin?: string };

/**
 * Принимаем порт только от собственного content script в основном фрейме активного документа.
 * Вкладка, документ и origin берутся из метаданных браузера, а не из сообщений.
 */
export function onConnect(port: chrome.runtime.Port): void {
  const s = port.sender as Sender | undefined;
  const tabId = s?.tab?.id;
  const origin = s?.origin ?? (s?.url ? new URL(s.url).origin : undefined);
  const valid =
    port.name === PORT_NAME &&
    !!s &&
    s.id === chrome.runtime.id &&
    tabId !== undefined &&
    s.frameId === 0 &&
    !!s.documentId &&
    (!s.documentLifecycle || s.documentLifecycle === 'active') &&
    !!origin &&
    /^https?:$/.test(new URL(origin).protocol);
  if (!valid || !s?.documentId || tabId === undefined || !origin) {
    diag({ event: 'port_reject' });
    port.disconnect();
    return;
  }
  const conn: Conn = {
    port,
    tabId,
    documentId: s.documentId,
    origin,
    host: new URL(origin).hostname,
    visible: true,
    minimized: false,
  };
  connections.set(conn.documentId, conn);
  port.onMessage.addListener((raw: unknown) => {
    void handle(conn, raw);
  });
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    if (connections.get(conn.documentId) === conn) connections.delete(conn.documentId);
    void documentLeft(conn);
  });
}

async function handle(conn: Conn, raw: unknown): Promise<void> {
  const parsed = ClientCommandSchema.safeParse(raw);
  if (!parsed.success) {
    diag({ event: 'invalid_command' });
    return;
  }
  try {
    await ensureReady();
    await dispatch(conn, parsed.data);
  } catch {
    notice(conn, 'Внутренняя ошибка расширения — попробуйте ещё раз', 'clientId' in parsed.data ? parsed.data.clientId : undefined);
  }
}

async function dispatch(conn: Conn, cmd: ClientCommand): Promise<void> {
  switch (cmd.type) {
    case 'HELLO':
      conn.visible = cmd.visible;
      conn.minimized = cmd.minimized;
      return pushState(conn);
    case 'SUBMIT_QUOTE':
      return submitQuote(conn, cmd);
    case 'SUBMIT_FOLLOWUP':
      return submitFollowup(conn, cmd);
    case 'RETRY':
      return retryTurn(conn, cmd);
    case 'STOP':
      return stopRequest(conn);
    case 'CLEAR_DIALOG':
      return clearDialog(conn);
    case 'AUTO_ENABLE':
      return setAutoEnabled(conn, true);
    case 'AUTO_DISABLE':
      return setAutoEnabled(conn, false);
    case 'AUTO_PAUSE':
      return setAutoPaused(conn, true, cmd.reason);
    case 'AUTO_RESUME':
      return setAutoPaused(conn, false);
    case 'SET_DELAY':
      if ((AUTO_DELAYS_MS as readonly number[]).includes(cmd.delayMs)) await saveSettings({ autoDelayMs: cmd.delayMs });
      return broadcastAll();
    case 'WINDOW_STATE':
      return setWindowState(conn, cmd.visible, cmd.minimized);
    case 'CHOICE_STATUS':
      await chrome.action.setTitle({ tabId: conn.tabId, title: `FloatAI · ${cmd.message}` }).catch(() => undefined);
      return;
    case 'SAVE_UI': {
      if (cmd.geometry !== undefined || cmd.opacity !== undefined) {
        await saveUiPrefs({ geometry: cmd.geometry, opacity: cmd.opacity });
      }
      const patch: Parameters<typeof saveSettings>[0] = {};
      if (cmd.template !== undefined) patch.template = cmd.template;
      if (cmd.translateLang !== undefined) patch.translateLang = cmd.translateLang;
      if (cmd.customInstruction !== undefined) patch.customInstruction = cmd.customInstruction;
      if (Object.keys(patch).length) {
        await saveSettings(patch);
        return broadcastAll();
      }
      return;
    }
    case 'EXCLUDE_THIS_SITE': {
      const settings = await getSettings();
      const next = await saveSettings({ exclusions: [...settings.exclusions, conn.host] });
      for (const c of connections.values()) {
        if (isExcluded(c.host, next.exclusions)) await setAuto(c.documentId, null);
      }
      return broadcastAll();
    }
    case 'OPEN_OPTIONS':
      await chrome.runtime.openOptionsPage();
      return;
    case 'LOAD_UI':
      await loadUi(conn.tabId, conn.documentId);
      return;
    case 'DIAG': {
      const { type: _type, ...sample } = cmd;
      await recordSample(sample);
      return;
    }
    case 'LEAVING':
      await documentLeft(conn);
      return;
  }
}
