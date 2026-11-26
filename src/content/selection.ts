import { KEYBOARD_SETTLE_MS, TRUSTED_INPUT_WINDOW_MS } from '../shared/constants';
import { charLength, hashText, randomId } from '../shared/hash';
import { extractSelectedContent, findUniqueVisibleRange, normalizeExtracted, type SelectedImage } from './extract';

export interface SelectionSnapshot {
  snapId: string;
  text: string;
  images: SelectedImage[];
  length: number;
  hash: string;
  hiddenExcluded: boolean;
  tooLong: boolean;
}

export type SnapCause = 'pointer' | 'keyboard' | 'initial';

export interface WatcherCallbacks {
  isOwnNode(node: Node | null): boolean;
  isOwnEvent(e: Event): boolean;
  isOwnOrEditable(el: Element): boolean;
  maxChars(): number;
  onSnapshot(snap: SelectionSnapshot | null, cause: SnapCause): void;
  /** Выделение снято или изменено не пользователем (скриптом страницы). */
  onCleared(): void;
  onPagePointerDown(): void;
  onViewportChange(): void;
  onVisibility(visible: boolean): void;
  onPageHide(): void;
  onPageShow(persisted: boolean): void;
}

interface RangeKey {
  an: Node | null;
  ao: number;
  fn: Node | null;
  fo: number;
}

/**
 * События выделения основного документа. Кандидат появляется только после доверенного ввода
 * (isTrusted pointerup / keydown не старше 1 с): программное выделение страницей игнорируется.
 */
export class SelectionWatcher {
  private pointerActive = false;
  private lastTrusted = Number.NEGATIVE_INFINITY;
  private kbTimer: ReturnType<typeof setTimeout> | null = null;
  private raf = 0;
  private lastKey: RangeKey | null = null;
  private readonly off: Array<() => void> = [];

  constructor(private readonly cb: WatcherCallbacks) {}

  start(): void {
    const opts = { capture: true, passive: true } as const;
    this.listen(window, 'pointerdown', (e) => this.onPointerDown(e as PointerEvent), opts);
    this.listen(window, 'pointerup', (e) => this.onPointerUp(e as PointerEvent), opts);
    this.listen(window, 'pointercancel', () => (this.pointerActive = false), opts);
    this.listen(window, 'blur', () => (this.pointerActive = false), { passive: true });
    this.listen(window, 'keydown', (e) => this.markTrusted(e), opts);
    this.listen(window, 'keyup', (e) => this.markTrusted(e), opts);
    this.listen(document, 'selectionchange', () => this.onSelectionChange(), { passive: true });
    this.listen(window, 'scroll', () => this.scheduleViewport(), opts);
    this.listen(window, 'resize', () => this.scheduleViewport(), { passive: true });
    this.listen(document, 'visibilitychange', () => this.cb.onVisibility(document.visibilityState === 'visible'), { passive: true });
    this.listen(window, 'pagehide', () => this.cb.onPageHide(), { passive: true });
    this.listen(window, 'pageshow', (e) => this.cb.onPageShow((e as PageTransitionEvent).persisted), { passive: true });
  }

  stop(): void {
    for (const f of this.off.splice(0)) f();
    this.clearKb();
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  /** Текущее выделение один раз — при открытии окна значком (только кнопка, не автоотправка). */
  emitInitial(): void {
    this.emit('initial');
  }

  currentHash(): string | null {
    const s = this.currentSnapshot();
    return s && !s.tooLong && !s.images.length ? s.hash : null;
  }

  currentRect(): DOMRect | null {
    const sel = document.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    const rects = range.getClientRects();
    return rects.length ? (rects[rects.length - 1] ?? null) : range.getBoundingClientRect();
  }

  private listen(target: EventTarget, type: string, fn: (e: Event) => void, opts: AddEventListenerOptions): void {
    target.addEventListener(type, fn, opts);
    this.off.push(() => target.removeEventListener(type, fn, opts));
  }

  private markTrusted(e: Event): void {
    if (e.isTrusted) this.lastTrusted = performance.now();
  }

  private onPointerDown(e: PointerEvent): void {
    if (!e.isTrusted || this.cb.isOwnEvent(e)) return;
    this.pointerActive = true;
    this.lastTrusted = performance.now();
    this.clearKb();
    this.cb.onPagePointerDown();
  }

  private onPointerUp(e: PointerEvent): void {
    if (!e.isTrusted) return;
    const own = this.cb.isOwnEvent(e);
    const wasActive = this.pointerActive;
    this.pointerActive = false;
    if (own && !wasActive) return;
    this.lastTrusted = performance.now();
    // Выделение окончательно фиксируется после mouseup — оцениваем на следующем тике.
    setTimeout(() => this.emit('pointer'), 0);
  }

  private onSelectionChange(): void {
    if (this.pointerActive) return;
    const sel = document.getSelection();
    const key = sel ? this.keyOf(sel) : null;
    if (key && this.lastKey && sameKey(key, this.lastKey)) return; // повторное событие того же выделения
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed || this.cb.isOwnNode(sel.anchorNode) || this.cb.isOwnNode(sel.focusNode)) {
      this.clearKb();
      this.lastKey = key;
      this.cb.onCleared();
      return;
    }
    if (performance.now() - this.lastTrusted > TRUSTED_INPUT_WINDOW_MS) {
      this.clearKb();
      this.lastKey = key;
      this.cb.onCleared();
      return;
    }
    // Клавиатурное изменение: скрываем кнопку и ждём, пока выделение перестанет меняться.
    this.cb.onCleared();
    this.clearKb();
    this.kbTimer = setTimeout(() => {
      this.kbTimer = null;
      this.emit('keyboard');
    }, KEYBOARD_SETTLE_MS);
  }

  private emit(cause: SnapCause): void {
    const sel = document.getSelection();
    this.lastKey = sel ? this.keyOf(sel) : null;
    this.cb.onSnapshot(this.currentSnapshot(), cause);
  }

  currentRange(): Range | null {
    const sel = document.getSelection();
    if (!sel || sel.rangeCount !== 1 || sel.isCollapsed) return null;
    if (this.cb.isOwnNode(sel.anchorNode) || this.cb.isOwnNode(sel.focusNode)) return null;
    return sel.getRangeAt(0);
  }

  findAnswer(range: Range, answer: string): Range | null {
    return findUniqueVisibleRange(range, answer, this.cb.isOwnOrEditable);
  }

  currentSnapshot(): SelectionSnapshot | null {
    const range = this.currentRange();
    if (!range) return null;
    const max = this.cb.maxChars();
    const approx = range.toString().length;
    if (approx > max * 3) {
      return { snapId: randomId(6), text: '', images: [], length: approx, hash: '', hiddenExcluded: false, tooLong: true };
    }
    const { text: raw, hiddenExcluded, images } = extractSelectedContent(range, (el) => this.cb.isOwnOrEditable(el));
    const text = normalizeExtracted(raw);
    if (!/[\p{L}\p{N}]/u.test(text)) return null;
    const length = charLength(text);
    if (length < 2) return null;
    const tooLong = length > max;
    return { snapId: randomId(6), text: tooLong ? '' : text, images, length, hash: hashText(text), hiddenExcluded, tooLong };
  }

  private keyOf(sel: Selection): RangeKey {
    return { an: sel.anchorNode, ao: sel.anchorOffset, fn: sel.focusNode, fo: sel.focusOffset };
  }

  private clearKb(): void {
    if (this.kbTimer) clearTimeout(this.kbTimer);
    this.kbTimer = null;
  }

  private scheduleViewport(): void {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.cb.onViewportChange();
    });
  }
}

function sameKey(a: RangeKey, b: RangeKey): boolean {
  return a.an === b.an && a.ao === b.ao && a.fn === b.fn && a.fo === b.fo;
}
