import { domProbe, normalizeExtracted } from './extract';
import { sameOption, writable, type Owner, type PlannedOption } from './writeGuard';

/**
 * Native drop-down lists inside one Moodle question, shared by the matching adapter (one list per row) and the missing
 * words adapter (one list per blank). Both read a list the same way and pick an option the way a user does.
 */
export const QUESTION_CHROME = '.info, .im-controls, .outcome, .feedback, .history, .validationerror, .questionflag';
export const HIDDEN = '[hidden], [inert], [aria-hidden="true"]';
/** Values of the empty first entry: Moodle's "0" for matching, and the empty value of "Select missing words". */
export const PLACEHOLDER_VALUES = ['0', ''];
const MAX_OPTIONS = 100;

export type ReadError = { error: string };

export function isVisible(element: Element): boolean {
  return element.getClientRects().length > 0 && getComputedStyle(element).visibility === 'visible' &&
    !element.closest(HIDDEN) && !domProbe().isHiddenSubtree(element);
}

/** The answer lists of a question: every select except those of the status block and the behaviour controls. */
export const questionLists = (question: Element): HTMLSelectElement[] =>
  Array.from(question.querySelectorAll('select')).filter((select) => !select.closest(QUESTION_CHROME));

export const optionLabel = (option: HTMLOptionElement): string => normalizeExtracted(option.text).replace(/\s+/g, ' ');
export const sameLabel = (a: string, b: string): boolean => a.toLocaleLowerCase() === b.toLocaleLowerCase();
export const sameElements = <T>(a: readonly T[], b: readonly T[]): boolean =>
  a.length === b.length && a.every((item, index) => item === b[index]);

/** An option the user can pick: not disabled or hidden, itself or through its group. */
export function availableOption(option: HTMLOptionElement): boolean {
  const group = option.parentElement instanceof HTMLOptGroupElement ? option.parentElement : null;
  return !option.disabled && !option.hidden && !group?.disabled && !group?.hidden && !option.closest(HIDDEN) &&
    getComputedStyle(option).display !== 'none';
}

/** The chosen option, read through `selectedIndex`: some DOM implementations keep `selectedOptions` stale. */
export const chosenOption = (select: HTMLSelectElement): HTMLOptionElement | undefined => select.options[select.selectedIndex] ?? undefined;

export interface ListRead {
  placeholder: HTMLOptionElement;
  /** Options the user can pick, with their IDs for the whole question. */
  options: { id: string; option: HTMLOptionElement }[];
  /** Every option element of the list, to notice a list the page rebuilt. */
  all: HTMLOptionElement[];
  /** The select value when FloatAI read it. */
  value: string;
  /** The option the user already chose. */
  filled?: string;
}

/**
 * Reads one list: the empty first entry by its place and value (never by its text, which differs between languages),
 * the options the user can pick, and the current choice. Two options with the same value, or with the same text, stop
 * the question: Moodle grades by the option itself, so FloatAI cannot tell which one the model means.
 * `where` names the list in messages, for example `{ of: 'строки 2', in: 'строке 2' }`. `idOf` gives an option its
 * question-wide ID.
 */
export function readList(
  select: HTMLSelectElement,
  where: { of: string; in: string },
  idOf: (option: HTMLOptionElement, label: string) => string,
): ListRead | ReadError {
  const all = Array.from(select.options);
  const placeholder = all[0];
  if (!placeholder || !PLACEHOLDER_VALUES.includes(placeholder.value)) {
    return { error: `В списке ${where.of} нет пустого варианта «Выбрать». Ответьте вручную` };
  }
  const values = all.map(({ value }) => value);
  if (new Set(values).size !== values.length || values.slice(1).some((value) => PLACEHOLDER_VALUES.includes(value))) {
    return { error: `Варианты в списке ${where.of} неоднозначны. Ответьте вручную` };
  }
  const offered = all.slice(1).filter(availableOption);
  if (!offered.length) return { error: `В списке ${where.of} нет доступных вариантов. Ответьте вручную` };
  if (offered.length > MAX_OPTIONS) return { error: 'В списке слишком много вариантов. Ответьте вручную' };
  const options: ListRead['options'] = [];
  for (const option of offered) {
    const text = optionLabel(option);
    if (!text) return { error: `У варианта в ${where.in} нет текста. Ответьте вручную` };
    if (options.some(({ option: other }) => sameLabel(optionLabel(other), text))) {
      return { error: `В списке ${where.of} вариант «${text.slice(0, 40)}» повторяется. Ответьте вручную` };
    }
    options.push({ id: idOf(option, text), option });
  }
  const current = select.selectedIndex >= 0 ? all[select.selectedIndex] : undefined;
  if (!current) return { error: `В списке ${where.of} ничего не выбрано. Ответьте вручную` };
  let filled: string | undefined;
  if (current !== placeholder) {
    filled = options.find(({ option }) => option === current)?.id;
    if (!filled) return { error: `В ${where.in} выбран недоступный вариант. Ответьте вручную` };
  }
  return { placeholder, options, all, value: select.value, filled };
}

const setSelectedIndex = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex')?.set;

/**
 * Picks the planned option in a list that still shows its empty entry, the way a user's choice does: the list gets
 * `input` and `change` events that bubble to the page's handlers. Right before the write it checks the list (attached,
 * in its question and form, enabled including its fieldset, visible, still empty) and the option (same element, value
 * and label, available). Returns false, without picking, if any of that changed, for example because a handler of an
 * earlier list disabled this one; and false after picking if a handler changed or replaced the list.
 */
export function chooseOption(select: HTMLSelectElement, planned: PlannedOption, placeholder: HTMLOptionElement, owner: Owner): boolean {
  const { option } = planned;
  if (!setSelectedIndex || !writable(select, owner) || chosenOption(select) !== placeholder || select.value !== placeholder.value ||
    !sameOption(select, planned) || !availableOption(option)) {
    return false;
  }
  setSelectedIndex.call(select, option.index);
  select.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  select.dispatchEvent(new Event('change', { bubbles: true }));
  return select.isConnected && chosenOption(select) === option && select.value === option.value;
}

/** How a partly filled question is reported. Lists filled before the page interfered stay as they are. */
export function interrupted(done: number, total: number): { ok: false; message: string } {
  return {
    ok: false,
    message: done ? `Страница изменила списки во время заполнения: выбрано ${done} из ${total}. Проверьте ответ` : 'Страница изменила список во время заполнения',
  };
}
