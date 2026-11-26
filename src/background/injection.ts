import { diag } from './diag';
import { precheckUrl, type UnsupportedReason } from './policy';
import { getSettings } from './settingsStore';

export const REASON_TEXT: Record<UnsupportedReason, string> = {
  internal: 'Это служебная страница браузера — расширения на ней не работают.',
  store: 'Магазин расширений защищён браузером — расширения на нём не работают.',
  file: 'Локальные файлы в этой версии FloatAI не поддерживаются.',
  excluded: 'Этот сайт в списке исключений FloatAI.',
  doctype: 'Это не обычная HTML-страница (например, PDF или изображение) — FloatAI здесь не работает.',
  blocked: 'Браузер или политика администратора не разрешают расширениям работать на этой странице.',
};

type Activation = 'toggle' | 'choice-hint';

/** Выполняется в изолированном мире страницы. */
function probe(activation: Activation): { html: boolean; handled: boolean } {
  const ct = document.contentType;
  const html = ct === 'text/html' || ct === 'application/xhtml+xml';
  if (!html) return { html, handled: false };
  if (globalThis.__floatAI) {
    if (activation === 'toggle') globalThis.__floatAI.toggle();
    else globalThis.__floatAI.highlightChoice();
    return { html, handled: true };
  }
  // Фиксируем границы до загрузки content script. undefined — обычное открытие окна.
  if (activation === 'choice-hint') {
    const selection = document.getSelection();
    globalThis.__floatAIInitialChoice = selection && !selection.isCollapsed && selection.rangeCount === 1
      ? selection.getRangeAt(0).cloneRange()
      : null;
  }
  return { html, handled: false };
}

function classifyInjectionError(e: unknown): UnsupportedReason {
  const m = e instanceof Error ? e.message : String(e);
  if (/gallery|webstore/i.test(m)) return 'store';
  if (/chrome:\/\/|edge:\/\/|about:|extension/i.test(m)) return 'internal';
  return 'blocked';
}

/** Клавиатурная команда сообщает об ошибке через подсказку значка. */
async function explain(tabId: number, reason: UnsupportedReason, activation: Activation): Promise<void> {
  const title = `FloatAI: ${REASON_TEXT[reason]}`;
  if (activation === 'choice-hint') {
    await chrome.action.setTitle({ tabId, title }).catch(() => undefined);
    return;
  }
  try {
    await chrome.action.setPopup({ tabId, popup: `explain.html#${reason}` });
    await chrome.action.openPopup();
  } catch {
    try {
      await chrome.action.setBadgeText({ tabId, text: '!' });
      await chrome.action.setTitle({ tabId, title });
    } catch {
      // вкладка закрыта
    }
  } finally {
    try {
      // Значение для вкладки само сбрасывается только при её закрытии — следующий клик снова должен идти в onClicked.
      await chrome.action.setPopup({ tabId, popup: '' });
    } catch {
      // вкладка закрыта
    }
  }
}

export async function injectInto(tabId: number, activation: Activation = 'toggle'): Promise<void> {
  try {
    const [res] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func: probe, args: [activation] });
    const r = res?.result;
    if (!r || !res.documentId) return explain(tabId, 'blocked', activation);
    if (!r.html) return explain(tabId, 'doctype', activation);
    if (r.handled) return;
    await chrome.scripting.executeScript({ target: { tabId, documentIds: [res.documentId] }, files: ['content.js'] });
  } catch (e) {
    diag({ event: 'inject_error' });
    return explain(tabId, classifyInjectionError(e), activation);
  }
}

/** Значок или команда Chrome предоставляют доступ к текущей вкладке через activeTab. */
export async function activateTab(tab: chrome.tabs.Tab, activation: Activation): Promise<void> {
  const tabId = tab.id;
  if (tabId === undefined) return;
  try {
    await chrome.action.setBadgeText({ tabId, text: '' });
    if (activation === 'toggle') await chrome.action.setTitle({ tabId, title: 'FloatAI' });
  } catch {
    // нет бейджа
  }
  const settings = await getSettings();
  const pre = precheckUrl(tab.url, settings.exclusions);
  if (pre) return explain(tabId, pre, activation);
  await injectInto(tabId, activation);
}
