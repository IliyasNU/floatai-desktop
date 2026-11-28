import { OptionsCommandSchema, type OptionsCommand } from '../shared/messages';
import type { OptionsResponse, OptionsView, Settings } from '../shared/types';
import { CONNECTION_TEST_MESSAGE } from '../shared/templates';
import { clip } from '../shared/classifyError';
import { normalizeBaseUrl } from '../shared/baseUrl';
import { chatCompletion, listModels } from './adapter';
import {
  apiView,
  deleteKey,
  getApiSession,
  hasPermission,
  notReadyText,
  saveApi,
  setVerified,
  stampOf,
  verifiedFor,
} from './apiConfig';
import { clearAllDialogs } from './dialogStore';
import { clearAllAuto, isExcluded, setAuto } from './policy';
import { abortAll, abortHost, connections, withKeepAlive } from './runtime';
import { broadcastAll, ensureReady } from './service';
import { getSettings, resetSettings, saveSettings } from './settingsStore';
import { clearSamples, readSamples } from './diag';
import { autoStartOpenTabs } from './injection';

export async function optionsView(): Promise<OptionsView> {
  const [settings, session] = await Promise.all([getSettings(), getApiSession()]);
  const permission = session ? await hasPermission(session.permissionPattern) : false;
  const verified = session ? verifiedFor(session) : null;
  return {
    settings,
    api: {
      baseUrl: session?.baseUrl ?? settings.baseUrl,
      host: session?.host ?? null,
      endpoint: session?.endpoint ?? null,
      model: session?.model ?? settings.model,
      hasKey: !!session?.apiKey,
      permission,
      verified: verified ? { ok: verified.ok, message: verified.message, at: verified.at } : null,
    },
  };
}

async function ok(message?: string): Promise<OptionsResponse> {
  return { ok: true, view: await optionsView(), message };
}

async function fail(error: string): Promise<OptionsResponse> {
  return { ok: false, error, view: await optionsView() };
}

/** Исключения важнее гранта: снимаем автоотправку на исключённых сайтах. */
async function enforceExclusions(settings: Settings): Promise<void> {
  for (const c of connections.values()) {
    if (isExcluded(c.host, settings.exclusions)) await setAuto(c.documentId, null);
  }
}

async function testConnection(): Promise<OptionsResponse> {
  const session = await getApiSession();
  const view = await apiView(session);
  if (!session || !view.ready) return fail(notReadyText(view));
  const settings = await getSettings();
  // The result belongs to this revision. The request runs outside the configuration lock.
  const stamp = stampOf(session);
  const r = await withKeepAlive(() =>
    chatCompletion(
      { endpoint: session.endpoint, apiKey: session.apiKey, model: session.model, timeoutMs: settings.timeoutSec * 1000, host: session.host },
      [{ role: 'user', content: CONNECTION_TEST_MESSAGE }],
      new AbortController().signal,
    ),
  );
  const verified = r.ok
    ? { ok: true, message: `Соединение работает: модель ответила «${clip(r.content, 40)}»`, at: Date.now() }
    : { ok: false, message: r.error.message, at: Date.now() };
  if (!(await setVerified(stamp, verified))) {
    return fail('Настройки API изменились во время проверки — результат не сохранён. Проверьте соединение снова');
  }
  return r.ok ? ok(verified.message) : fail(verified.message);
}

export async function handleOptions(cmd: OptionsCommand): Promise<OptionsResponse> {
  await ensureReady();
  switch (cmd.type) {
    case 'OPT_GET':
      return ok();
    case 'OPT_LIST_MODELS': {
      const norm = normalizeBaseUrl(cmd.baseUrl);
      if (!norm.ok) return fail(norm.error);
      const session = await getApiSession();
      const apiKey = cmd.apiKey?.trim() || (session?.baseUrl === norm.baseUrl ? session.apiKey : '');
      if (!apiKey) return fail('Введите ключ для этого адреса API');
      if (!(await hasPermission(norm.permissionPattern))) return fail(`Нет разрешения на доступ к ${norm.host}`);
      const result = await listModels(norm.baseUrl, apiKey);
      if ('error' in result) return fail(result.error);
      return { ok: true, view: await optionsView(), models: result.models };
    }
    case 'OPT_SAVE_SETTINGS': {
      const next = await saveSettings(cmd.settings);
      if (!next.diagnostics) await clearSamples();
      await enforceExclusions(next);
      await broadcastAll();
      await autoStartOpenTabs();
      return ok('Настройки сохранены');
    }
    case 'OPT_SAVE_API': {
      const r = await saveApi({ baseUrl: cmd.baseUrl, model: cmd.model, apiKey: cmd.apiKey });
      if (!r.ok) return fail(r.error);
      await saveSettings({ baseUrl: r.session.baseUrl, model: r.session.model });
      if (r.hadConfig && r.changed) abortAll('config');
      if (r.oldPattern) {
        try {
          await chrome.permissions.remove({ origins: [r.oldPattern] });
        } catch {
          // разрешение уже снято
        }
      }
      await broadcastAll();
      return ok(r.keyDropped ? 'Адрес изменился — прежний ключ удалён. Введите ключ для нового адреса' : 'Сохранено');
    }
    case 'OPT_DELETE_KEY':
      abortAll('config');
      await deleteKey();
      await broadcastAll();
      return ok('Ключ удалён');
    case 'OPT_TEST':
      return testConnection();
    case 'OPT_REVOKE': {
      const session = await getApiSession();
      if (session) {
        abortHost(session.host, 'permission');
        try {
          await chrome.permissions.remove({ origins: [session.permissionPattern] });
        } catch {
          // уже отозвано
        }
      }
      await broadcastAll();
      return ok('Разрешение отозвано');
    }
    case 'OPT_CLEAR_DIALOGS':
      abortAll('clear');
      await clearAllDialogs();
      await broadcastAll();
      return ok('Диалоги очищены');
    case 'OPT_DIAG_GET':
      return { ok: true, view: await optionsView(), diagnostics: await readSamples() };
    case 'OPT_DIAG_CLEAR':
      await clearSamples();
      return { ok: true, view: await optionsView(), message: 'Журнал диагностики очищен', diagnostics: [] };
    case 'OPT_RESET':
      await resetSettings();
      await clearSamples();
      await clearAllAuto();
      await broadcastAll();
      return ok('Настройки сброшены');
  }
}

export function onMessage(
  msg: unknown,
  sender: chrome.runtime.MessageSender,
  sendResponse: (r: OptionsResponse) => void,
): boolean | undefined {
  // Только страницы самого расширения; content scripts имеют URL страницы и сюда не проходят.
  if (sender.id !== chrome.runtime.id || !sender.url || !sender.url.startsWith(chrome.runtime.getURL(''))) return undefined;
  const parsed = OptionsCommandSchema.safeParse(msg);
  if (!parsed.success) {
    sendResponse({ ok: false, error: 'Некорректная команда' });
    return undefined;
  }
  handleOptions(parsed.data).then(sendResponse, () => sendResponse({ ok: false, error: 'Внутренняя ошибка расширения' }));
  return true;
}
