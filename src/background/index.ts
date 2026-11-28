import { onConnect } from './clientHandlers';
import { deleteDialogsForTab, newDialog, saveDialog } from './dialogStore';
import { forgetTab } from './clickTabs';
import { activateTab, autoStartOpenTabs, autoStartTab, injectInto, resumeClickMode } from './injection';
import { onMessage } from './optionsHandlers';
import { removeAutoForTab, setAuto } from './policy';
import { abortDocument, abortHost, connections } from './runtime';
import { getApiSession } from './apiConfig';
import { broadcastAll, ensureReady, pauseAuto } from './service';
import { restrictStorageAccess } from './storage';
import { CHOICE_HINT_COMMAND } from '../shared/constants';

// Слушатели регистрируются синхронно на верхнем уровне — требование MV3 для пробуждения worker.
void restrictStorageAccess();
void ensureReady();

chrome.action.onClicked.addListener((tab) => {
  void activateTab(tab, 'toggle');
});

async function handleAnswerCommand(tab?: chrome.tabs.Tab): Promise<void> {
  const active = tab ?? (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
  if (active) await activateTab(active, 'choice-hint');
}

function onCommand(command: string, tab?: chrome.tabs.Tab): void {
  if (command === CHOICE_HINT_COMMAND) void handleAnswerCommand(tab);
}

chrome.commands.onCommand.addListener(onCommand);

chrome.runtime.onConnect.addListener(onConnect);
chrome.runtime.onMessage.addListener(onMessage);

chrome.permissions.onRemoved.addListener((removed) => {
  void (async () => {
    const session = await getApiSession();
    if (session && (removed.origins ?? []).includes(session.permissionPattern)) {
      abortHost(session.host, 'permission');
      for (const c of connections.values()) await pauseAuto(c, 'нет разрешения на доступ к API');
    }
    await broadcastAll();
  })();
});

chrome.permissions.onAdded.addListener(() => {
  void broadcastAll();
  void autoStartOpenTabs();
});

// Click mode: the next quiz page of a tab where the user loaded FloatAI gets it again.
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'complete') {
    void autoStartTab(tabId);
    void resumeClickMode(tabId);
  }
});

chrome.runtime.onStartup.addListener(() => { void autoStartOpenTabs(); });
chrome.runtime.onInstalled.addListener(() => { void autoStartOpenTabs(); });
// Covers restored tabs and already open pages when the unpacked extension is reloaded.
void autoStartOpenTabs();

chrome.tabs.onRemoved.addListener((tabId) => {
  void (async () => {
    await forgetTab(tabId);
    for (const c of [...connections.values()]) {
      if (c.tabId === tabId) {
        abortDocument(c.documentId, 'left');
        await setAuto(c.documentId, null);
        connections.delete(c.documentId);
      }
    }
    const docs = await deleteDialogsForTab(tabId);
    for (const d of docs) abortDocument(d, 'left');
    await removeAutoForTab(tabId);
  })();
});

if (__FLOATAI_TEST__) {
  // Тестовый хук: клик по панели браузера не автоматизируется, поэтому e2e открывает окно напрямую.
  // The storage functions let a browser test measure real quota use of a large history.
  (globalThis as unknown as { __floataiTest: unknown }).__floataiTest = { injectInto, onCommand, newDialog, saveDialog, deleteDialogsForTab };
}
