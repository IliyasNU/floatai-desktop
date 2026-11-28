import { createRoot } from 'react-dom/client';
import css from './ui/styles.css?inline';
import { App } from './ui/App';
import type { Controller } from './controller';
import './globals';

/**
 * ui.js: the chat window, its Markdown and its styles. The worker loads it into a document that already runs content.js
 * when the window or a message in it is first needed. Loading it twice draws nothing twice.
 */
function mountUi(): void {
  const core = globalThis.__floatAICore;
  if (!core || core.ui) return;
  const ctl = core.ctl as Controller;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  core.shadow.adoptedStyleSheets = [sheet];
  const root = createRoot(core.container);
  root.render(<App ctl={ctl} />);
  core.ui = { unmount: () => root.unmount() };
}

mountUi();
