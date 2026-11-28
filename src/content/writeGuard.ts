import { domProbe, normalizeExtracted } from './extract';

/**
 * Checks that every multi-control adapter makes right before each single write. A page handler that runs on the `input`
 * or `change` event of an earlier write may disable, hide, move or replace a later control, or fill it; FloatAI must then
 * stop before touching that control, report what it already did, and never undo it.
 */

const HIDDEN = '[hidden], [inert], [aria-hidden="true"]';

export type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

/** The question and form a control belonged to when FloatAI read it. */
export interface Owner {
  question: Element;
  form: HTMLFormElement | null;
}

export const ownerOf = (control: Control, question: Element): Owner => ({ question, form: control.form });

/**
 * Whether a control is disabled the way the browser decides it: its own `disabled`, or a disabled fieldset around it,
 * except inside that fieldset's first legend. jsdom and old engines do not always apply the fieldset rule to `:disabled`.
 */
export function isDisabled(control: Control): boolean {
  if (control.disabled || control.matches(':disabled')) return true;
  for (let fieldset = control.closest('fieldset'); fieldset; fieldset = fieldset.parentElement?.closest('fieldset') ?? null) {
    if (!fieldset.disabled) continue;
    const legend = fieldset.querySelector(':scope > legend');
    if (!legend?.contains(control)) return true;
  }
  return false;
}

function shown(element: Element): boolean {
  return element.getClientRects().length > 0 && getComputedStyle(element).visibility === 'visible' &&
    !element.closest(HIDDEN) && !domProbe().isHiddenSubtree(element);
}

/**
 * Whether FloatAI may write into `control` now: attached, still inside the question and form it was read from, enabled
 * (including a disabled fieldset), not read-only, not inert or hidden, and visible itself or through one of `labels`
 * (Moodle hides some radios and shows their labels).
 */
export function writable(control: Control, owner: Owner, labels: readonly Element[] = []): boolean {
  if (!control.isConnected || !owner.question.isConnected || !owner.question.contains(control)) return false;
  if (control.form !== owner.form || isDisabled(control) || control.closest('[inert]')) return false;
  const choice = control instanceof HTMLInputElement && (control.type === 'radio' || control.type === 'checkbox');
  if (!choice && !(control instanceof HTMLSelectElement) && control.readOnly) return false;
  return shown(control) || labels.some((label) => label.isConnected && shown(label));
}

/** An option as FloatAI planned to pick it: the same element, value and label, still in its list and available. */
export interface PlannedOption {
  option: HTMLOptionElement;
  value: string;
  label: string;
}

const labelOf = (option: HTMLOptionElement): string => normalizeExtracted(option.text).replace(/\s+/g, ' ');

export function planOption(option: HTMLOptionElement): PlannedOption {
  return { option, value: option.value, label: labelOf(option) };
}

export function sameOption(select: HTMLSelectElement, planned: PlannedOption): boolean {
  const { option } = planned;
  const group = option.parentElement instanceof HTMLOptGroupElement ? option.parentElement : null;
  return option.isConnected && select.contains(option) && option.value === planned.value && labelOf(option) === planned.label &&
    !option.disabled && !option.hidden && !group?.disabled && !group?.hidden && !option.closest(HIDDEN);
}
