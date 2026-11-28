import { forgetTab, isRememberedTab, rememberTab } from './clickTabs';
import { diag } from './diag';
import { precheckUrl, type UnsupportedReason } from './policy';
import { getSettings } from './settingsStore';
import { withLock } from './mutex';
import { answerableQuestionSelector } from '../content/moodleTypes';

export const REASON_TEXT: Record<UnsupportedReason, string> = {
  internal: 'Это служебная страница браузера — расширения на ней не работают.',
  store: 'Магазин расширений защищён браузером — расширения на нём не работают.',
  file: 'Локальные файлы в этой версии FloatAI не поддерживаются.',
  excluded: 'Этот сайт в списке исключений FloatAI.',
  doctype: 'Это не обычная HTML-страница (например, PDF или изображение) — FloatAI здесь не работает.',
  blocked: 'Браузер или политика администратора не разрешают расширениям работать на этой странице.',
};

/** The user clicked the icon or pressed the shortcut. */
type UserActivation = 'toggle' | 'choice-hint';
/** `resume` reuses activeTab; `auto` uses the persistent site access granted in settings. */
type Activation = UserActivation | 'resume' | 'auto';

/**
 * Выполняется в изолированном мире страницы. Chrome serializes this function, so it uses only its arguments.
 * `questions` is the selector of answerable Moodle questions (see answerableQuestionSelector).
 */
export function probe(activation: Activation, questions: string): { html: boolean; handled: boolean } {
  const ct = document.contentType;
  const html = ct === 'text/html' || ct === 'application/xhtml+xml';
  if (!html) return { html, handled: false };
  if (globalThis.__floatAI) {
    if (activation === 'toggle') globalThis.__floatAI.toggle();
    else if (activation === 'choice-hint') globalThis.__floatAI.highlightChoice();
    return { html, handled: true };
  }
  if (activation === 'resume' || activation === 'auto') {
    // The bootstrap is already listening, or there is nothing to answer on this page yet. Manual continuation needs a
    // Moodle question. Automatic launch also handles questions added later.
    if (globalThis.__floatAIBoot) return { html, handled: true };
    if (activation === 'resume' && !document.querySelector(questions)) return { html, handled: true };
    return { html, handled: false };
  }
  // The icon or the shortcut opens FloatAI as the user asked, whatever a bootstrap click left behind.
  globalThis.__floatAIResume = undefined;
  globalThis.__floatAIPendingClick = undefined;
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
async function explain(tabId: number, reason: UnsupportedReason, activation: UserActivation): Promise<void> {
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

/**
 * Runs FloatAI in the tab. Returns false if the page could not be reached. Automatic activations stay quiet.
 * The icon and the shortcut load the engine (content.js); its window (ui.js) follows when shown. Automatic start and
 * the next quiz page of a tab load only the click-mode bootstrap (bootstrap.js), which asks for the engine on a click.
 */
export async function injectInto(tabId: number, activation: Activation = 'toggle'): Promise<boolean> {
  return withLock(`inject:${tabId}`, () => injectDocument(tabId, activation));
}

async function injectDocument(tabId: number, activation: Activation): Promise<boolean> {
  const fail = async (reason: UnsupportedReason): Promise<false> => {
    if (activation === 'toggle' || activation === 'choice-hint') await explain(tabId, reason, activation);
    return false;
  };
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] }, func: probe, args: [activation, answerableQuestionSelector()],
    });
    const r = res?.result;
    if (!r || !res.documentId) return fail('blocked');
    if (!r.html) return fail('doctype');
    if (r.handled) return true;
    const file = activation === 'resume' || activation === 'auto' ? 'bootstrap.js' : 'content.js';
    await chrome.scripting.executeScript({ target: { tabId, documentIds: [res.documentId] }, files: [file] });
    return true;
  } catch (e) {
    if (activation === 'toggle' || activation === 'choice-hint') diag({ event: 'inject_error' });
    return fail(classifyInjectionError(e));
  }
}

/** Loads the chat window into a document whose engine asked for it. Quiet if the page is gone or access ended. */
export async function loadUi(tabId: number, documentId: string): Promise<void> {
  await withLock(`inject:${tabId}`, async () => {
    try {
      await chrome.scripting.executeScript({ target: { tabId, documentIds: [documentId] }, files: ['ui.js'] });
    } catch {
      diag({ event: 'inject_error' });
    }
  });
}

type ContentSender = chrome.runtime.MessageSender & { documentId?: string; documentLifecycle?: string };

/**
 * The bootstrap saw a click on a question and asks for the engine. Only our own content script in the main frame of an
 * active document may ask, only in click mode, and never on an excluded site. The engine goes into that document only.
 */
export async function loadCore(sender: ContentSender): Promise<boolean> {
  const tabId = sender.tab?.id;
  const documentId = sender.documentId;
  if (sender.id !== chrome.runtime.id || tabId === undefined || sender.frameId !== 0 || !documentId) return false;
  if (sender.documentLifecycle && sender.documentLifecycle !== 'active') return false;
  const settings = await getSettings();
  if (settings.answerTrigger !== 'click' || precheckUrl(sender.url, settings.exclusions)) return false;
  return withLock(`inject:${tabId}`, async () => {
    try {
      await chrome.scripting.executeScript({ target: { tabId, documentIds: [documentId] }, files: ['content.js'] });
      return true;
    } catch {
      diag({ event: 'inject_error' });
      return false;
    }
  });
}

/** Значок или команда Chrome предоставляют доступ к текущей вкладке через activeTab. */
export async function activateTab(tab: chrome.tabs.Tab, activation: UserActivation): Promise<void> {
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
  // In click mode FloatAI loads itself again on the next quiz pages of this tab: see `resumeClickMode`.
  await rememberTab(tabId);
}

/**
 * A tab finished loading a page. In click mode, if the user loaded FloatAI in this tab before, FloatAI loads again on a
 * page with a Moodle question and keeps its window hidden, so a click on the next quiz page works right away.
 * Chrome keeps the page access from the icon or shortcut while the tab stays on the same site. Once it is gone,
 * the tab is forgotten, and the user loads FloatAI again.
 */
export async function resumeClickMode(tabId: number): Promise<void> {
  if (!(await isRememberedTab(tabId))) return;
  const settings = await getSettings();
  if (settings.answerTrigger !== 'click') return;
  // Chrome gives the address only to an extension that may access the page.
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab?.url) return forgetTab(tabId);
  if (precheckUrl(tab.url, settings.exclusions)) return;
  if (!(await injectInto(tabId, 'resume'))) await forgetTab(tabId);
}

/** Persistent permission replaces activeTab only for the user's enabled automatic launch. */
export async function autoStartTab(tabId: number): Promise<void> {
  try {
    const settings = await getSettings();
    if (!settings.autoStart || settings.answerTrigger !== 'click') return;
    const tab = await chrome.tabs.get(tabId);
    if (!tab.url?.startsWith('https://') || precheckUrl(tab.url, settings.exclusions)) return;
    const origin = `${new URL(tab.url).origin}/*`;
    if (!(await chrome.permissions.contains({ origins: [origin] }))) return;
    await injectInto(tabId, 'auto');
  } catch {
    // A closed tab, withheld site access, or a protected document needs no popup.
  }
}

export async function autoStartOpenTabs(): Promise<void> {
  const settings = await getSettings();
  if (!settings.autoStart || settings.answerTrigger !== 'click') return;
  const tabs = await chrome.tabs.query({}).catch(() => []);
  await Promise.all(tabs.map((tab) => tab.id === undefined ? undefined : autoStartTab(tab.id)));
}
