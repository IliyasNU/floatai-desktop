/** Elements whose click already does something on the page. A click on them or inside them stays theirs. */
const INTERACTIVE = [
  'a[href]', 'area[href]', 'button', 'input', 'textarea', 'select', 'option', 'optgroup', 'label', 'summary', 'details',
  'audio[controls]', 'video[controls]', 'iframe', 'embed', 'object',
  '[contenteditable]:not([contenteditable="false"])', '[draggable="true"]', '[tabindex]:not([tabindex="-1"])', '[onclick]',
  '[aria-haspopup]:not([aria-haspopup="false"])',
  // Items and blanks of Moodle drag-and-drop questions: a press on them starts a drag.
  '.que .draghome', '.que .drop', '.que .dropzone', '.que .dragitem',
  '.que.ordering .sortablelist',
  '.que.ddmarker .marker',
  ...['button', 'link', 'checkbox', 'radio', 'switch', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'tab',
    'combobox', 'textbox', 'searchbox', 'slider', 'spinbutton', 'treeitem'].map((role) => `[role="${role}"]`),
].join(', ');

/** Movement between press and release, in CSS pixels, that turns a click into a drag. */
const DRAG_PX = 4;
/** Longer than the usual double-click interval, so the first click of a double click never counts. */
export const CLICK_SETTLE_MS = 500;

export function isInteractive(target: Element): boolean {
  if (target.closest(INTERACTIVE) || (target instanceof HTMLElement && target.isContentEditable)) return true;
  // Page scripts often mark a clickable widget only with the pointer cursor.
  return getComputedStyle(target).cursor === 'pointer';
}

export interface PlainClickOptions {
  isOwnEvent(e: Event): boolean;
  /** Whether a click on this element may start an action. Checked on the click and again when it settles. */
  accepts(target: Element): boolean;
  onClick(target: Element, url: string): void;
}

type Press = { x: number; y: number; target: EventTarget | null; hadSelection: boolean };

/**
 * Reports a plain single left click on page content that is not interactive, once the double-click interval has passed.
 * A double click, a drag, a click that only clears a selection, a modified or keyboard click, and a click the page
 * cancels are not reported. The watcher never stops or delays the page's own handling of a click.
 */
export class PlainClickWatcher {
  private press: Press | null = null;
  private pending: { timer: ReturnType<typeof setTimeout>; target: Element; url: string; event: MouseEvent } | null = null;
  private listening = false;

  constructor(private readonly opts: PlainClickOptions) {}

  start(): void {
    if (this.listening) return;
    this.listening = true;
    window.addEventListener('pointerdown', this.onPointerDown, { capture: true, passive: true });
    window.addEventListener('dblclick', this.cancel, { capture: true, passive: true });
    document.addEventListener('click', this.onClick, { passive: true });
  }

  stop(): void {
    this.cancel();
    this.press = null;
    if (!this.listening) return;
    this.listening = false;
    window.removeEventListener('pointerdown', this.onPointerDown, { capture: true });
    window.removeEventListener('dblclick', this.cancel, { capture: true });
    document.removeEventListener('click', this.onClick);
  }

  /** Drops a click that has not settled yet. */
  cancel = (): void => {
    if (this.pending) clearTimeout(this.pending.timer);
    this.pending = null;
  };

  private onPointerDown = (e: PointerEvent): void => {
    // A new press ends the wait: it starts the second click of a double click, a drag, or a click elsewhere.
    this.cancel();
    const selection = document.getSelection();
    this.press = e.isPrimary
      ? { x: e.clientX, y: e.clientY, target: e.composedPath()[0] ?? null, hadSelection: !!selection && !selection.isCollapsed }
      : null;
  };

  private onClick = (e: MouseEvent): void => {
    const press = this.press;
    this.press = null;
    // `detail` counts clicks: 0 for a keyboard or script click, 2 and more inside a double or triple click.
    if (!e.isTrusted || e.button !== 0 || e.detail !== 1 || e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) return;
    const target = e.composedPath()[0];
    // A press that ends a selection is the user clearing it, not asking for an answer.
    if (!press || press.hadSelection || press.target !== target || Math.hypot(e.clientX - press.x, e.clientY - press.y) > DRAG_PX) return;
    if (!(target instanceof Element) || target.getRootNode() !== document || this.opts.isOwnEvent(e)) return;
    if (!this.selectionCollapsed() || !this.opts.accepts(target) || isInteractive(target)) return;
    this.cancel();
    const url = location.href;
    this.pending = { target, url, event: e, timer: setTimeout(() => this.settle(), CLICK_SETTLE_MS) };
  };

  private settle(): void {
    const pending = this.pending;
    this.pending = null;
    if (!pending || pending.event.defaultPrevented || !pending.target.isConnected || !this.selectionCollapsed()) return;
    if (isInteractive(pending.target) || !this.opts.accepts(pending.target)) return;
    this.opts.onClick(pending.target, pending.url);
  }

  private selectionCollapsed(): boolean {
    const selection = document.getSelection();
    return !selection || selection.isCollapsed;
  }
}
