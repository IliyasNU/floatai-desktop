/** A bounded textual rendering of native visible MathML. No scripts, annotations or phantom content are read. */
export function mathText(root: Element, hidden: (e: Element) => boolean): string | null {
  if (root.localName !== 'math' || root.namespaceURI !== 'http://www.w3.org/1998/Math/MathML') return null;
  let nodes = 0;
  const leaf = (node: Node, depth = 0): string => {
    if (++nodes > 2000 || depth > 64) return '[MathML limit]';
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
    if (node.nodeType !== Node.ELEMENT_NODE || hidden(node as Element)) return '';
    return Array.from(node.childNodes, (child) => leaf(child, depth + 1)).join('');
  };
  const read = (e: Element, depth = 0): string => {
    if (++nodes > 2000 || depth > 64) return '[MathML limit]';
    const tag = e.localName.toLowerCase();
    if (hidden(e) || ['annotation', 'annotation-xml', 'mphantom', 'script', 'style'].includes(tag)) return '';
    if (['mi', 'mn', 'mo', 'mtext', 'ms'].includes(tag)) return leaf(e).trim().replace(/\u2062/g, '*').replace(/\u2061/g, ' ').replace(/\u2063/g, ',').replace(/\u2064/g, '+');
    const elements = Array.from(e.children);
    if (tag === 'semantics') return elements[0] ? read(elements[0], depth + 1) : '';
    if (tag === 'maction') {
      const selected = e.getAttribute('actiontype') === 'toggle' ? Number(e.getAttribute('selection') ?? 1) - 1 : 0;
      return elements[selected] ? read(elements[selected]!, depth + 1) : '';
    }
    const c = elements.map((el) => read(el, depth + 1));
    const a = c[0] ?? '', b = c[1] ?? '', third = c[2] ?? '';
    switch (tag) {
      case 'math': case 'mrow': case 'mstyle': case 'mpadded': return c.join(' ');
      case 'mspace': return ' ';
      case 'mfrac': return Number.parseFloat(e.getAttribute('linethickness') ?? '') === 0 ? `stack(${a}, ${b})` : `(${a})/(${b})`;
      case 'msup': return `(${a})^(${b})`;
      case 'msub': return `(${a})_(${b})`;
      case 'msubsup': return `(${a})_(${b})^(${third})`;
      case 'msqrt': return `sqrt(${c.join(' ')})`;
      case 'mroot': return `root(${b}, ${a})`;
      case 'munder': return `under(${a}, ${b})`;
      case 'mover': return `over(${a}, ${b})`;
      case 'munderover': return `underover(${a}, ${b}, ${third})`;
      case 'mfenced': {
        const separators = Array.from((e.getAttribute('separators') ?? ',').replace(/\s/g, ''));
        const inner = c.map((value, i) => i ? `${separators[Math.min(i - 1, separators.length - 1)] ?? ''} ${value}` : value).join('');
        return `${(e.getAttribute('open') ?? '(').slice(0, 4)}${inner}${(e.getAttribute('close') ?? ')').slice(0, 4)}`;
      }
      case 'mtable': return `[${c.join('; ')}]`;
      case 'mtr': case 'mlabeledtr': return c.join(', ');
      case 'mtd': return c.join(' ');
      default: return `${tag}(${c.join(', ')})`;
    }
  };
  return ` ${read(root).replace(/\s+/g, ' ').trim()} `;
}
