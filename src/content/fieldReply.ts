import { extractVisibleText, normalizeExtracted } from './extract';

type TextField = HTMLInputElement | HTMLTextAreaElement;

const PRIVATE_FIELD = /password|passcode|pin.?code|otp|token|secret|verification|one.?time|card.?number/i;

export function isEmptyTextField(node: EventTarget | null): node is TextField {
  if (!(node instanceof HTMLTextAreaElement) && !(node instanceof HTMLInputElement && node.type === 'text')) return false;
  if (node.getRootNode() !== document || node.value !== '' || node.matches(':disabled, [readonly]')) return false;
  if (!node.getClientRects().length || getComputedStyle(node).visibility !== 'visible') return false;
  if (node.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  const autocomplete = node.getAttribute('autocomplete')?.trim().toLowerCase() || node.form?.getAttribute('autocomplete');
  if (autocomplete && !/^(on|off)$/i.test(autocomplete)) return false;
  return !PRIVATE_FIELD.test([node.id, node.name, node.placeholder, node.getAttribute('aria-label')].join(' '));
}

export function readFieldContext(field: TextField, host: HTMLElement, limit: number): { text: string; truncated: boolean } {
  const scope = field.closest('fieldset, [role="group"], section, article, form, main') ?? field.parentElement;
  if (!scope || scope === document.body) return { text: '', truncated: false };
  const range = document.createRange();
  range.selectNodeContents(scope);
  const { text } = extractVisibleText(range, (el) =>
    el === host || el.matches('input, textarea, select, button, [hidden], [inert], [aria-hidden="true"]') ||
    (el instanceof HTMLElement && el.isContentEditable),
  );
  const hint = normalizeExtracted(field.getAttribute('aria-label') || field.placeholder);
  const visible = normalizeExtracted(text);
  const chars = Array.from(hint ? `${hint}\n${visible}`.trim() : visible);
  return { text: chars.slice(0, limit).join(''), truncated: chars.length > limit };
}

export function writeFieldReply(field: TextField, draft: string): boolean {
  if (!isEmptyTextField(field)) return false;
  const multiline = field instanceof HTMLTextAreaElement;
  const value = multiline ? draft.trim() : draft.replace(/\s+/g, ' ').trim();
  if (!value || (field.maxLength >= 0 && value.length > field.maxLength)) return false;
  const prototype = multiline ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setValue = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  if (!setValue) return false;
  setValue.call(field, value);
  field.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: value }));
  return field.value === value;
}
