import { createRoot } from 'react-dom/client';
import css from './ui/styles.css?inline';
import { App } from './ui/App';
import { Controller } from './controller';

declare global {
  var __floatAI: { toggle(): void } | undefined;
}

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

/** Один экземпляр на документ основного фрейма; окно живёт в closed shadow root. */
function mount(): void {
  const host = document.createElement('floatai-root');
  // Через CSSOM, а не атрибут style: строгий CSP страницы это не блокирует.
  for (const [k, v] of Object.entries(HOST_STYLE)) host.style.setProperty(k, v, 'important');
  const shadow = host.attachShadow({ mode: __FLOATAI_TEST__ ? 'open' : 'closed' });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  shadow.adoptedStyleSheets = [sheet];
  const container = document.createElement('div');
  container.className = 'fa-root';
  shadow.appendChild(container);
  // Набор текста в окне не должен срабатывать как горячие клавиши страницы.
  for (const type of ['keydown', 'keyup', 'keypress']) container.addEventListener(type, (e) => e.stopPropagation());
  document.documentElement.appendChild(host);

  const root = createRoot(container);
  const ctl = new Controller(host, container, () => {
    root.unmount();
    host.remove();
    globalThis.__floatAI = undefined;
  });
  globalThis.__floatAI = { toggle: () => ctl.toggle() };
  root.render(<App ctl={ctl} />);
  ctl.start();
}

if (!globalThis.__floatAI) mount();
