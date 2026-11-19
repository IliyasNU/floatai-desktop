import { onConnect } from './clientHandlers';
import { deleteDialogsForTab } from './dialogStore';
import { injectInto, onActionClicked } from './injection';
import { onMessage } from './optionsHandlers';
import { removeAutoForTab, setAuto } from './policy';
import { abortDocument, abortHost, connections } from './runtime';
import { getApiSession } from './apiConfig';
import { broadcastAll, ensureReady, pauseAuto } from './service';
import { restrictStorageAccess } from './storage';

// Слушатели регистрируются синхронно на верхнем уровне — требование MV3 для пробуждения worker.
void restrictStorageAccess();
void ensureReady();

chrome.action.onClicked.addListener((tab) => {
  void onActionClicked(tab);
});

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
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void (async () => {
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
  (globalThis as unknown as { __floataiTest: unknown }).__floataiTest = { injectInto };
}
