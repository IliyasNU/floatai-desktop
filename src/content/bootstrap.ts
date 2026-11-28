import { LOAD_CORE_MESSAGE } from './globals';
import { QUESTION_TEXT_HINT } from './moodleTypes';
import { PlainClickWatcher } from './questionClick';

/**
 * The click-mode bootstrap: what automatic start and the next quiz page of a tab load instead of all of FloatAI.
 * It only listens, through event delegation, for a plain click on the text of a Moodle question, so questions the page
 * adds later work too. It scans nothing, polls nothing and adds nothing to the page. On such a click it asks the worker
 * for content.js, which answers this first click once it has loaded. The chat window (ui.js) loads only when shown.
 */
function start(): void {
  if (globalThis.__floatAI || globalThis.__floatAIBoot) return;
  let asked = false;
  const watcher = new PlainClickWatcher({
    isOwnEvent: () => false,
    accepts: (target) => !!target.closest(QUESTION_TEXT_HINT),
    onClick: (target, url) => {
      if (globalThis.__floatAI) return;
      globalThis.__floatAIPendingClick = { target, url, at: Date.now() };
      if (asked) return;
      asked = true;
      globalThis.__floatAIResume = true;
      const done = (ok: unknown): void => {
        if (ok === true) return;
        asked = false;
        globalThis.__floatAIPendingClick = undefined;
      };
      try {
        chrome.runtime.sendMessage({ type: LOAD_CORE_MESSAGE }).then((r: unknown) => done((r as { ok?: unknown } | undefined)?.ok), () => done(false));
      } catch {
        // The extension was updated or removed: this page keeps no FloatAI.
        watcher.stop();
      }
    },
  });
  watcher.start();
  globalThis.__floatAIBoot = {
    dispose: () => {
      watcher.stop();
      globalThis.__floatAIBoot = undefined;
    },
  };
}

start();
