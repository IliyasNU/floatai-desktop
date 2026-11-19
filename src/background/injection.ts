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

/** Выполняется в изолированном мире страницы: тип документа и переключение уже открытого окна. */
function probe(): { html: boolean; toggled: boolean } {
  const ct = document.contentType;
  const html = ct === 'text/html' || ct === 'application/xhtml+xml';
  const g = globalThis as unknown as { __floatAI?: { toggle(): void } };
  if (html && g.__floatAI) {
    g.__floatAI.toggle();
    return { html, toggled: true };
  }
  return { html, toggled: false };
}

function classifyInjectionError(e: unknown): UnsupportedReason {
  const m = e instanceof Error ? e.message : String(e);
  if (/gallery|webstore/i.test(m)) return 'store';
  if (/chrome:\/\/|edge:\/\/|about:|extension/i.test(m)) return 'internal';
  return 'blocked';
}

/** Объяснение через попап расширения; если openPopup недоступен — бейдж и подсказка значка. */
async function explain(tabId: number, reason: UnsupportedReason): Promise<void> {
  try {
    await chrome.action.setPopup({ tabId, popup: `explain.html#${reason}` });
    await chrome.action.openPopup();
  } catch {
    try {
      await chrome.action.setBadgeText({ tabId, text: '!' });
      await chrome.action.setTitle({ tabId, title: `FloatAI: ${REASON_TEXT[reason]}` });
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

export async function injectInto(tabId: number): Promise<void> {
  try {
    const [res] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func: probe });
    const r = res?.result as { html: boolean; toggled: boolean } | undefined;
    if (!r) return explain(tabId, 'blocked');
    if (!r.html) return explain(tabId, 'doctype');
    if (r.toggled) return;
    await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['content.js'] });
  } catch (e) {
    diag({ event: 'inject_error' });
    return explain(tabId, classifyInjectionError(e));
  }
}

/** Клик по значку — единственный способ активировать FloatAI на странице (activeTab). */
export async function onActionClicked(tab: chrome.tabs.Tab): Promise<void> {
  const tabId = tab.id;
  if (tabId === undefined) return;
  try {
    await chrome.action.setBadgeText({ tabId, text: '' });
  } catch {
    // нет бейджа
  }
  const settings = await getSettings();
  const pre = precheckUrl(tab.url, settings.exclusions);
  if (pre) return explain(tabId, pre);
  await injectInto(tabId);
}
