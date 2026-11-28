import type { FloatAICore } from './globals';
import { Controller } from './controller';

const HOST_STYLE: Record<string, string> = {
  all: 'initial',
  position: 'fixed',
  top: '0',
  left: '0',
  width: '0',
  height: '0',
  'z-index': '2147483647',
  display: 'block',
};

/**
 * content.js: the question and chat engine, without the window. Один экземпляр на документ основного фрейма; окно
 * живёт в closed shadow root и рисуется ui.js, который worker загружает, когда окно или его подсказка впервые нужны.
 */
function mount(): void {
  const initialChoice = globalThis.__floatAIInitialChoice;
  globalThis.__floatAIInitialChoice = undefined;
  const resumed = globalThis.__floatAIResume === true;
  globalThis.__floatAIResume = undefined;
  const pendingClick = globalThis.__floatAIPendingClick;
  globalThis.__floatAIPendingClick = undefined;
  // The bootstrap's listener stops here: the engine handles every later click itself.
  globalThis.__floatAIBoot?.dispose();
  const host = document.createElement('floatai-root');
  // Через CSSOM, а не атрибут style: строгий CSP страницы это не блокирует.
  for (const [k, v] of Object.entries(HOST_STYLE)) host.style.setProperty(k, v, 'important');
  const shadow = host.attachShadow({ mode: __FLOATAI_TEST__ ? 'open' : 'closed' });
  const container = document.createElement('div');
  container.className = 'fa-root';
  shadow.appendChild(container);
  // Набор текста в окне не должен срабатывать как горячие клавиши страницы.
  for (const type of ['keydown', 'keyup', 'keypress']) container.addEventListener(type, (e) => e.stopPropagation());
  document.documentElement.appendChild(host);

  const core: FloatAICore = { ctl: null, shadow, container, ui: null };
  const ctl = new Controller(host, container, initialChoice === undefined && !resumed, () => {
    core.ui?.unmount();
    core.ui = null;
    host.remove();
    globalThis.__floatAI = undefined;
    globalThis.__floatAICore = undefined;
  }, () => !!core.ui);
  core.ctl = ctl;
  globalThis.__floatAICore = core;
  globalThis.__floatAI = { toggle: () => ctl.toggle(), highlightChoice: () => ctl.highlightChoice() };
  ctl.start();
  if (initialChoice !== undefined) ctl.highlightChoice(initialChoice);
  if (pendingClick) ctl.answerPendingClick(pendingClick);
}

if (!globalThis.__floatAI) mount();
