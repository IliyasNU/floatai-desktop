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

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'IFRAME', 'OBJECT', 'EMBED', 'svg', 'SVG', 'CANVAS']);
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

/**
 * Видимый текст выделения. Скрытые элементы, поля форм, редактируемые области и интерфейс
 * расширения исключаются; `hiddenExcluded` сообщает, что что-то было пропущено.
 */
export function extractVisibleText(
  range: Range,
  isOwnOrEditable: (el: Element) => boolean,
  probe: VisibilityProbe = domProbe(),
): ExtractResult {
  const root = range.commonAncestorContainer;
  const rootEl = root.nodeType === Node.ELEMENT_NODE ? (root as Element) : root.parentElement;
  if (!rootEl) return { text: '', hiddenExcluded: false };
  for (let el: Element | null = rootEl; el; el = el.parentElement) {
    if (isOwnOrEditable(el) || SKIP_TAGS.has(el.tagName) || probe.isHiddenSubtree(el)) {
      return { text: '', hiddenExcluded: true };
    }
  }

  let hidden = false;
  const doc = rootEl.ownerDocument;
  const walker = doc.createTreeWalker(rootEl, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!range.intersectsNode(node)) return NodeFilter.FILTER_REJECT;
      if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as Element;
        if (SKIP_TAGS.has(el.tagName) || isOwnOrEditable(el) || probe.isHiddenSubtree(el)) {
          if ((el.textContent ?? '').trim() && !SKIP_TAGS.has(el.tagName)) hidden = true;
          return NodeFilter.FILTER_REJECT;
        }
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  const blockOf = new Map<Element, Element>();
  const nearestBlock = (el: Element): Element => {
    const cached = blockOf.get(el);
    if (cached) return cached;
    let cur: Element = el;
    while (cur !== rootEl && cur.parentElement && !probe.isBlock(cur)) cur = cur.parentElement;
    blockOf.set(el, cur);
    return cur;
  };

  const parts: string[] = [];
  let lastBlock: Element | null = null;
  const visit = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const t = node as Text;
      const parent = t.parentElement;
      if (!parent) return;
      let data = t.data;
      if (t === range.startContainer && t === range.endContainer) data = data.slice(range.startOffset, range.endOffset);
      else if (t === range.startContainer) data = data.slice(range.startOffset);
      else if (t === range.endContainer) data = data.slice(0, range.endOffset);
      if (!data) return;
      if (probe.isHiddenText(parent)) {
        if (data.trim()) hidden = true;
        return;
      }
      const block = nearestBlock(parent);
      if (lastBlock && block !== lastBlock) parts.push('\n');
      lastBlock = block;
      parts.push(data.replace(/[ \t\r\n\f]+/g, ' '));
    } else if ((node as Element).tagName === 'BR') {
      parts.push('\n');
    }
  };

  if (root.nodeType === Node.TEXT_NODE) visit(root);
  else for (let n = walker.nextNode(); n; n = walker.nextNode()) visit(n);

  return { text: parts.join(''), hiddenExcluded: hidden };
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
