import { MAX_SELECTION_IMAGES } from '../shared/constants';
import { imageMarker } from '../shared/selectionImage';
import { mathText } from './mathText';

/** Проверки видимости. По умолчанию — computed style; в тестах подменяются. */
export interface VisibilityProbe {
  /** Элемент скрывает всё поддерево (display:none, opacity:0, sr-only, за пределами документа). */
  isHiddenSubtree(el: Element): boolean;
  /** Текст внутри элемента невидим (visibility, шрифт < 2px, прозрачный цвет). */
  isHiddenText(parent: Element): boolean;
  isBlock(el: Element): boolean;
}

export interface ExtractResult {
  text: string;
  hiddenExcluded: boolean;
}

export interface SelectedImage {
  element: HTMLImageElement;
  source: string;
}

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'IFRAME', 'OBJECT', 'EMBED', 'svg', 'SVG', 'CANVAS', 'annotation', 'annotation-xml', 'mphantom']);
const BLOCK_DISPLAYS = new Set([
  'block',
  'flex',
  'grid',
  'list-item',
  'table',
  'table-row',
  'table-cell',
  'table-caption',
  'flow-root',
  'table-row-group',
  'table-header-group',
  'table-footer-group',
]);

const isTransparent = (color: string): boolean => color === 'transparent' || /^rgba\(.*,\s*0(\.0+)?\s*\)$/.test(color);

export function domProbe(): VisibilityProbe {
  const cache = new WeakMap<Element, CSSStyleDeclaration>();
  const cs = (el: Element): CSSStyleDeclaration => {
    let s = cache.get(el);
    if (!s) {
      s = getComputedStyle(el);
      cache.set(el, s);
    }
    return s;
  };
  return {
    isHiddenSubtree(el) {
      const s = cs(el);
      if (s.display === 'none' || s.getPropertyValue('content-visibility') === 'hidden') return true;
      if (Number.parseFloat(s.opacity) === 0) return true;
      const clip = s.getPropertyValue('clip');
      const clipPath = s.getPropertyValue('clip-path');
      const clipped =
        s.overflow === 'hidden' ||
        s.overflowX === 'hidden' ||
        (clip !== '' && clip !== 'auto') ||
        (clipPath !== '' && clipPath !== 'none');
      if (clipped || s.position === 'absolute' || s.position === 'fixed') {
        const r = el.getBoundingClientRect();
        if (clipped && (r.width <= 1 || r.height <= 1)) return true; // sr-only и подобные
        if (r.right + window.scrollX <= 0 || r.bottom + window.scrollY <= 0) return true; // left: -9999px
      }
      return false;
    },
    isHiddenText(parent) {
      const s = cs(parent);
      return s.visibility !== 'visible' || Number.parseFloat(s.fontSize) < 2 || isTransparent(s.color);
    },
    isBlock(el) {
      return BLOCK_DISPLAYS.has(cs(el).display);
    },
  };
}

type TextPart = { node: Text; start: number; end: number };
type VisiblePart = TextPart | SelectedImage | { literal: string } | '\n';

/** Text to put in place of an element and its subtree, or `null` to read the element as usual. Checked before visibility. */
export type ElementMarker = (el: Element) => string | null;

function collectVisibleParts(
  range: Range,
  isOwnOrEditable: (el: Element) => boolean,
  probe: VisibilityProbe,
  includeImages = false,
  marker?: ElementMarker,
  tableRows = false,
): { parts: VisiblePart[]; hiddenExcluded: boolean } {
  const root = range.commonAncestorContainer;
  const rootEl = root.nodeType === Node.ELEMENT_NODE ? (root as Element) : root.parentElement;
  if (!rootEl) return { parts: [], hiddenExcluded: false };
  for (let el: Element | null = rootEl; el; el = el.parentElement) {
    if (isOwnOrEditable(el) || SKIP_TAGS.has(el.tagName) || probe.isHiddenSubtree(el)) {
      return { parts: [], hiddenExcluded: true };
    }
  }

  let hidden = false;
  let imageCount = 0;
  const blockOf = new Map<Element, Element>();
  const nearestBlock = (el: Element): Element => {
    const cached = blockOf.get(el);
    if (cached) return cached;
    let cur: Element = el;
    while (cur !== rootEl && cur.parentElement && !probe.isBlock(cur)) cur = cur.parentElement;
    blockOf.set(el, cur);
    return cur;
  };

  const parts: VisiblePart[] = [];
  let lastBlock: Element | null = null;
  // With `tableRows`, cells of one table row stay on one line, so a row reads as "Mars | 2" instead of one cell per line.
  const separator = (previous: Element, next: Element): VisiblePart => {
    const a = previous.closest('td, th');
    const b = next.closest('td, th');
    return tableRows && a && b && a !== b && a.parentElement === b.parentElement ? { literal: ' | ' } : '\n';
  };
  const doc = rootEl.ownerDocument;
  const walker = doc.createTreeWalker(rootEl, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!range.intersectsNode(node)) return NodeFilter.FILTER_REJECT;
      if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as Element;
        // The walker asks in document order, so a marker lands between the text before and after its element.
        const literal = marker?.(el);
        if (literal !== null && literal !== undefined) {
          if (literal) {
            const block = nearestBlock(el);
            if (lastBlock && block !== lastBlock) parts.push(separator(lastBlock, block));
            lastBlock = block;
            parts.push({ literal });
          }
          return NodeFilter.FILTER_REJECT;
        }
        if (SKIP_TAGS.has(el.tagName) || isOwnOrEditable(el) || probe.isHiddenSubtree(el)) {
          if ((el.textContent ?? '').trim() && !SKIP_TAGS.has(el.tagName)) hidden = true;
          return NodeFilter.FILTER_REJECT;
        }
        const mathRange = el.localName === 'math' ? doc.createRange() : null;
        mathRange?.selectNodeContents(el);
        const fullMath = mathRange && range.compareBoundaryPoints(Range.START_TO_START, mathRange) <= 0 && range.compareBoundaryPoints(Range.END_TO_END, mathRange) >= 0;
        const math = fullMath ? mathText(el, (e) => SKIP_TAGS.has(e.tagName) || isOwnOrEditable(e) || probe.isHiddenSubtree(e) || probe.isHiddenText(e)) : null;
        if (math !== null) {
          const block = nearestBlock(el);
          if (lastBlock && block !== lastBlock) parts.push(separator(lastBlock, block));
          lastBlock = block;
          parts.push({ literal: math });
          return NodeFilter.FILTER_REJECT;
        }
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  const visit = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const t = node as Text;
      const parent = t.parentElement;
      if (!parent) return;
      const start = t === range.startContainer ? range.startOffset : 0;
      const end = t === range.endContainer ? range.endOffset : t.length;
      if (start === end) return;
      if (probe.isHiddenText(parent)) {
        if (t.data.slice(start, end).trim()) hidden = true;
        return;
      }
      const block = nearestBlock(parent);
      if (lastBlock && block !== lastBlock) parts.push(separator(lastBlock, block));
      lastBlock = block;
      parts.push({ node: t, start, end });
    } else if (includeImages && node instanceof HTMLImageElement && imageCount <= MAX_SELECTION_IMAGES) {
      const { width, height } = node.getBoundingClientRect();
      if (node.closest('[hidden], [inert], [aria-hidden="true"]') || getComputedStyle(node).visibility !== 'visible' ||
        width <= 0 || height <= 0) return;
      const block = nearestBlock(node);
      if (lastBlock && block !== lastBlock) parts.push(separator(lastBlock, block));
      lastBlock = block;
      parts.push({ element: node, source: node.currentSrc || node.src });
      imageCount++;
    } else if ((node as Element).tagName === 'BR') {
      parts.push('\n');
    }
  };

  if (root.nodeType === Node.TEXT_NODE) visit(root);
  else for (let n = walker.nextNode(); n; n = walker.nextNode()) visit(n);

  return { parts, hiddenExcluded: hidden };
}

function textOfPart(part: VisiblePart): string {
  if (typeof part === 'string') return part;
  if ('literal' in part) return part.literal;
  return 'node' in part ? part.node.data.slice(part.start, part.end).replace(/[ \t\r\n\f]+/g, ' ') : '';
}

/** Видимый текст выделения без полей, скрытых элементов и интерфейса расширения. */
export function extractVisibleText(
  range: Range,
  isOwnOrEditable: (el: Element) => boolean,
  probe: VisibilityProbe = domProbe(),
): ExtractResult {
  const { parts, hiddenExcluded } = collectVisibleParts(range, isOwnOrEditable, probe);
  return { text: parts.map(textOfPart).join(''), hiddenExcluded };
}

/**
 * `firstImage` continues image numbering when several parts of a page go into one request.
 * `marker` replaces chosen elements with text, for example a blank of a question with its label. `tableRows` keeps the
 * cells of one table row on one line, separated by " | ".
 */
export function extractSelectedContent(
  range: Range,
  isOwnOrEditable: (el: Element) => boolean,
  firstImage = 1,
  marker?: ElementMarker,
  tableRows = false,
): ExtractResult & { images: SelectedImage[] } {
  const { parts, hiddenExcluded } = collectVisibleParts(range, isOwnOrEditable, domProbe(), true, marker, tableRows);
  const images: SelectedImage[] = [];
  const text = parts.map((part) => {
    if (typeof part === 'string' || !('element' in part)) return textOfPart(part);
    images.push(part);
    return ` ${imageMarker(firstImage + images.length - 1)} `;
  }).join('');
  return { text, hiddenExcluded, images };
}

export function findUniqueVisibleRange(
  range: Range,
  answer: string,
  isOwnOrEditable: (el: Element) => boolean,
  probe: VisibilityProbe = domProbe(),
): Range | null {
  if (!answer.trim() || answer.length > 2000) return null;
  const { parts } = collectVisibleParts(range, isOwnOrEditable, probe);
  const positions: Array<{ part: TextPart; offset: number; end: number }> = [];
  let text = '';
  for (const part of parts) {
    if (typeof part === 'string') {
      text += part;
    } else if ('node' in part) {
      const offset = text.length;
      text += part.node.data.slice(part.start, part.end);
      positions.push({ part, offset, end: text.length });
    }
  }

  const literal = answer.trim().split(/\s+/u).map((word) => word.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&')).join('\\s+');
  const pattern = new RegExp('(?<![\\p{L}\\p{M}\\p{N}_])' + literal + '(?![\\p{L}\\p{M}\\p{N}_])', 'gu');
  const match = pattern.exec(text);
  if (!match) return null;
  pattern.lastIndex = match.index + (Array.from(match[0])[0]?.length ?? 1);
  if (pattern.test(text)) return null;

  const end = match.index + match[0].length;
  const first = positions.find((p) => match.index >= p.offset && match.index < p.end);
  const last = positions.find((p) => end > p.offset && end <= p.end);
  if (!first || !last) return null;
  const result = range.cloneRange();
  result.setStart(first.part.node, first.part.start + match.index - first.offset);
  result.setEnd(last.part.node, last.part.start + end - last.offset);
  return result;
}

const NBSP = new RegExp(String.fromCharCode(0xa0), 'g');

export function normalizeExtracted(raw: string): string {
  return raw
    .replace(NBSP, ' ')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
