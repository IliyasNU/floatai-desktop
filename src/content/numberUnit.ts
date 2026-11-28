import { PLAIN_NUMBER, UNIT_SPEC_HEADER, type NumberUnit, type UnitSpec } from '../shared/answerReply';
import { domProbe, extractSelectedContent, normalizeExtracted, type SelectedImage } from './extract';
import { BEHAVIOUR_CONTROLS } from './moodleTypes';
import { sameSelectedImages } from './selectionImages';
import { ownerOf, writable } from './writeGuard';

/**
 * Moodle numerical, calculated and simple calculated questions whose unit is chosen apart from the number. The number
 * box and the unit control belong together: Moodle grades the number in the chosen unit.
 *
 * Markup of question/type/numerical/renderer.php (calculated types use the same renderer), checked on Moodle 4.5:
 * - the number box: `input[type=text]` named `q{usage}:{slot}_answer`;
 * - unit radios: `span.unitchoices` with one `label.unitchoice` per unit, each wrapping `input[type=radio]` named
 *   `…_unit`, whose value is the unit text. There is no "Clear my choice" radio;
 * - or a unit list: `select` named `…_unit` whose first option "Choose..." has the value "";
 * - the unit control stands before or after the box, as the teacher set ("units go on the left").
 * A unit typed into the same box as the number has no separate control. That stays the plain text box path.
 *
 * FloatAI sends the question text and the visible unit labels with IDs U1, U2, … and never reads the answer, the units'
 * multipliers or the tolerance from anything hidden.
 */
const QUESTION = '.que';
const CONDITION = '.qtext';
const QUESTION_CHROME = '.info, .im-controls, .outcome, .feedback, .history, .validationerror, .questionflag';
const HIDDEN = '[hidden], [inert], [aria-hidden="true"]';
const UNIT_CHOICES = '.unitchoices';
/** Unit controls next to a number box: radios in `.unitchoices`, or a list named `…_unit`. */
export const UNIT_CONTROLS = `${UNIT_CHOICES}, select[name$="_unit"], input[type="radio"][name$="_unit"]`;
const MAX_UNITS = 30;
const NOT_CONTROLS = new Set(['hidden', 'submit', 'button', 'image', 'reset']);

function isVisible(element: Element): boolean {
  return element.getClientRects().length > 0 && getComputedStyle(element).visibility === 'visible' &&
    !element.closest(HIDDEN) && !domProbe().isHiddenSubtree(element);
}

type UnitControl =
  | { kind: 'radio'; radios: HTMLInputElement[] }
  | { kind: 'select'; select: HTMLSelectElement; placeholder: HTMLOptionElement; all: HTMLOptionElement[] };

export interface UnitOption {
  /** U1, U2, … in page order. */
  id: string;
  text: string;
  /** The unit's radio or option. */
  element: HTMLInputElement | HTMLOptionElement;
}

export interface NumberUnitQuestion {
  question: Element;
  box: HTMLInputElement;
  /** The box value when FloatAI read it. */
  value: string;
  control: UnitControl;
  units: UnitOption[];
  /** The unit the user already chose. FloatAI keeps it. */
  filled?: string;
  unitPosition: UnitSpec['unitPosition'];
  /** The condition, then the JSON list of units, as sent to the provider. */
  text: string;
  images: SelectedImage[];
  hiddenExcluded: boolean;
}

type ReadError = { error: string };
type Read = Omit<NumberUnitQuestion, 'text'> & { condition: string; numberFilled: boolean };

const unclear = (): ReadError => ({ error: 'Не удалось связать поле для числа с выбором единицы. Ответьте вручную' });
const labelText = (text: string): string => normalizeExtracted(text).replace(/\s+/g, ' ').trim();
const sameLabel = (a: string, b: string): boolean => a.toLocaleLowerCase() === b.toLocaleLowerCase();

const skip = (host: HTMLElement) => (el: Element): boolean =>
  el === host || el.matches(`input, textarea, select, button, ${HIDDEN}, ${QUESTION_CHROME}, ${UNIT_CHOICES}`) ||
  (el instanceof HTMLElement && el.isContentEditable);

function availableOption(option: HTMLOptionElement): boolean {
  const group = option.parentElement instanceof HTMLOptGroupElement ? option.parentElement : null;
  return !option.disabled && !option.hidden && !group?.disabled && !group?.hidden && !option.closest(HIDDEN) &&
    getComputedStyle(option).display !== 'none';
}

/** The visible text of a radio's labels, without the radio. Images in a unit label are not supported. */
function radioLabel(radio: HTMLInputElement, question: Element, host: HTMLElement): string | ReadError {
  const labels = Array.from(radio.labels ?? []).filter((label) => question.contains(label));
  if (!labels.length) return { error: 'У единицы нет подписи. Ответьте вручную' };
  const parts: string[] = [];
  for (const label of labels) {
    const range = document.createRange();
    range.selectNodeContents(label);
    const { text, images } = extractSelectedContent(range, (el) => el === host || el.matches(`input, ${HIDDEN}`));
    if (images.length) return { error: 'Единица показана картинкой. Ответьте вручную' };
    parts.push(text);
  }
  return labelText(parts.join(' '));
}

/** The number box, the unit control and their current values, without the "already answered" checks. */
function readParts(question: Element, host: HTMLElement): Read | ReadError {
  const conditions = question.querySelectorAll(CONDITION);
  const condition = conditions[0];
  if (conditions.length !== 1 || !condition || question.querySelector(QUESTION) || question.parentElement?.closest(QUESTION)) {
    return { error: 'Не удалось определить условие вопроса: структура неоднозначна. Ответьте вручную' };
  }
  const controls = Array.from(question.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea'))
    .filter((el) => !(el instanceof HTMLInputElement && NOT_CONTROLS.has(el.type)) && !el.closest(BEHAVIOUR_CONTROLS));
  const boxes: HTMLInputElement[] = [];
  const radios: HTMLInputElement[] = [];
  const lists: HTMLSelectElement[] = [];
  for (const control of controls) {
    if (control instanceof HTMLInputElement && (control.type === 'text' || control.type === 'number')) boxes.push(control);
    else if (control instanceof HTMLInputElement && control.type === 'radio') radios.push(control);
    else if (control instanceof HTMLSelectElement) lists.push(control);
    else return { error: 'В вопросе есть поля, которые FloatAI здесь не заполняет. Ответьте вручную' };
  }
  const [box] = boxes;
  if (!box || boxes.length !== 1) return { error: 'В вопросе должно быть одно поле для числа. Ответьте вручную' };
  // Moodle names both controls after the question: q{usage}:{slot}_answer and q{usage}:{slot}_unit.
  if (!box.name.endsWith('_answer')) return unclear();
  const unitName = `${box.name.slice(0, -'_answer'.length)}_unit`;
  if ((radios.length && lists.length) || lists.length > 1) return { error: 'В вопросе несколько способов выбрать единицу. Ответьте вручную' };
  const groups = question.querySelectorAll(UNIT_CHOICES);
  const group = groups[0];
  let control: UnitControl;
  if (radios.length) {
    if (groups.length !== 1 || !group || radios.some((radio) => radio.name !== unitName || radio.form !== box.form || !group.contains(radio))) return unclear();
    control = { kind: 'radio', radios };
  } else {
    const [select] = lists;
    if (!select || groups.length || select.name !== unitName || select.form !== box.form) return unclear();
    const all = Array.from(select.options);
    const placeholder = all[0];
    if (!placeholder || placeholder.value !== '') return { error: 'В списке единиц нет пустого варианта «Выбрать». Ответьте вручную' };
    control = { kind: 'select', select, placeholder, all };
  }

  if (box.disabled || box.readOnly || !isVisible(box)) return { error: 'Поле для числа недоступно. Ответьте вручную' };
  const units: UnitOption[] = [];
  let filled: string | undefined;
  const add = (text: string, element: UnitOption['element']): ReadError | null => {
    if (!text) return { error: 'У единицы нет подписи. Ответьте вручную' };
    if (units.some((unit) => sameLabel(unit.text, text))) return { error: `Единица «${text.slice(0, 20)}» повторяется. Ответьте вручную` };
    units.push({ id: `U${units.length + 1}`, text, element });
    return null;
  };
  if (control.kind === 'radio') {
    for (const radio of control.radios) {
      const label = radioLabel(radio, question, host);
      if (typeof label !== 'string') return label;
      const shown = isVisible(radio) || Array.from(radio.labels ?? []).some(isVisible);
      if (radio.disabled || !shown) return { error: 'Часть единиц недоступна. Ответьте вручную' };
      const problem = add(label, radio);
      if (problem) return problem;
      if (radio.checked) filled = units.at(-1)?.id;
    }
  } else {
    const { select, placeholder, all } = control;
    if (select.disabled || select.multiple || !isVisible(select)) return { error: 'Список единиц недоступен. Ответьте вручную' };
    const values = all.map(({ value }) => value);
    if (new Set(values).size !== values.length) return { error: 'Варианты в списке единиц неоднозначны. Ответьте вручную' };
    for (const option of all.slice(1).filter(availableOption)) {
      const problem = add(labelText(option.text), option);
      if (problem) return problem;
    }
    const chosen = select.selectedIndex >= 0 ? all[select.selectedIndex] : undefined;
    if (!chosen) return { error: 'В списке единиц ничего не выбрано. Ответьте вручную' };
    if (chosen !== placeholder) {
      filled = units.find(({ element }) => element === chosen)?.id;
      if (!filled) return { error: 'Выбрана недоступная единица. Ответьте вручную' };
    }
  }
  if (!units.length) return { error: 'Не найдены единицы измерения. Ответьте вручную' };
  if (units.length > MAX_UNITS) return { error: 'В вопросе слишком много единиц. Ответьте вручную' };

  const first = control.kind === 'radio' ? control.radios[0]! : control.select;
  const unitPosition = first.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING ? 'before' : 'after';
  const range = document.createRange();
  range.selectNodeContents(condition);
  const head = extractSelectedContent(range, skip(host));
  return {
    question, box, value: box.value, control, units, filled, unitPosition,
    images: head.images, hiddenExcluded: head.hiddenExcluded, condition: normalizeExtracted(head.text),
    // A number box reports an empty value while it holds unfinished input such as "-".
    numberFilled: box.value !== '' || box.validity.badInput,
  };
}

/** One numerical or calculated question with a separate unit control, as FloatAI sends it, or why FloatAI cannot fill it. */
export function readNumberUnit(question: Element, host: HTMLElement): NumberUnitQuestion | ReadError {
  const read = readParts(question, host);
  if ('error' in read) return read;
  if (read.numberFilled && read.filled) return { error: 'Ответ уже введён. Измените его вручную' };
  // A number without its unit is ambiguous: FloatAI does not guess which unit the user meant.
  if (read.numberFilled) return { error: 'Число уже введено, а единица не выбрана. Выберите единицу сами или очистите поле' };
  if (!read.condition) return { error: 'В вопросе нет текста для отправки. Ответьте вручную' };
  const spec: UnitSpec = {
    units: read.units.map(({ id, text }) => ({ id, text })),
    unitPosition: read.unitPosition,
    ...(read.filled ? { filled: read.filled } : {}),
  };
  const { condition, numberFilled: _, ...rest } = read;
  return { ...rest, text: `${condition}\n\n${UNIT_SPEC_HEADER}\n${JSON.stringify(spec)}` };
}

const sameElements = <T>(a: readonly T[], b: readonly T[]): boolean => a.length === b.length && a.every((item, index) => item === b[index]);

function sameControl(a: UnitControl, b: UnitControl): boolean {
  if (a.kind === 'radio' && b.kind === 'radio') return sameElements(a.radios, b.radios);
  if (a.kind === 'select' && b.kind === 'select') return a.select === b.select && a.placeholder === b.placeholder && sameElements(a.all, b.all);
  return false;
}

/** The question, its box, its unit control and both values are as they were when FloatAI read it. */
export function sameNumberUnit(saved: NumberUnitQuestion, current: NumberUnitQuestion): boolean {
  return saved.question === current.question && saved.text === current.text && sameSelectedImages(saved.images, current.images) &&
    saved.box === current.box && saved.value === current.value && saved.filled === current.filled &&
    saved.unitPosition === current.unitPosition && sameControl(saved.control, current.control) &&
    sameElements(saved.units.map(({ element }) => element), current.units.map(({ element }) => element));
}

export type NumberUnitApplyResult = { ok: true; keptUnit: boolean } | { ok: false; message: string };

const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
const setSelectedIndex = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex')?.set;

/** The unit chosen on the page now, by its ID in `units`. */
function chosenUnit(control: UnitControl, units: UnitOption[]): string | undefined {
  const element = control.kind === 'radio' ? control.radios.find((radio) => radio.checked) : control.select.options[control.select.selectedIndex];
  return units.find((unit) => unit.element === element)?.id;
}

/**
 * Writes the number into the box and chooses the unit, the way a user does: the box gets `input` and `change` events, a
 * unit radio gets a click, and a unit list gets `input` and `change` events. The whole answer and the page are checked
 * before the first change. A unit the user already chose stays. Reports success only after it has read both values
 * back, and stops as soon as the page changes or replaces a control.
 */
export function applyNumberUnit(saved: NumberUnitQuestion, answer: NumberUnit, host: HTMLElement): NumberUnitApplyResult {
  const current = saved.question.isConnected ? readNumberUnit(saved.question, host) : null;
  if (!current || 'error' in current || !sameNumberUnit(saved, current)) return { ok: false, message: 'Вопрос или ответ на странице изменился' };
  const unit = current.units.find(({ id }) => id === answer.unit);
  const { box } = current;
  if (!unit || (current.filled && current.filled !== unit.id) || !PLAIN_NUMBER.test(answer.number) ||
    (box.maxLength >= 0 && answer.number.length > box.maxLength)) {
    return { ok: false, message: 'Ответ не подходит к вопросу' };
  }
  if (!setValue || !setSelectedIndex) return { ok: false, message: 'Браузер не дал вписать ответ' };
  const unitControl = (element: HTMLInputElement | HTMLOptionElement): HTMLInputElement | HTMLSelectElement | null =>
    element instanceof HTMLInputElement ? element : current.control.kind === 'select' ? current.control.select : null;
  const boxOwner = ownerOf(box, saved.question);
  const target = unitControl(unit.element);
  const unitOwner = target ? ownerOf(target, saved.question) : null;
  const unitLabels = unit.element instanceof HTMLInputElement ? Array.from(unit.element.labels ?? []) : [];
  if (!writable(box, boxOwner) || (!current.filled && (!target || !unitOwner || !writable(target, unitOwner, unitLabels)))) {
    return { ok: false, message: 'Поле или единица недоступны для ввода. Ответьте вручную' };
  }

  setValue.call(box, answer.number);
  box.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: answer.number }));
  box.dispatchEvent(new Event('change', { bubbles: true }));
  if (!saved.question.isConnected || !box.isConnected || box.value !== answer.number) {
    return { ok: false, message: 'Страница изменила поле для числа во время заполнения. Проверьте ответ' };
  }
  const halfway = { ok: false as const, message: 'Страница изменила вопрос во время заполнения: число вписано, а единица не выбрана. Проверьте ответ' };
  if (!current.filled) {
    const { element } = unit;
    // An input or change handler of the box may have disabled, hidden or moved the unit control, or chosen a unit.
    if (!element.isConnected || element.disabled || !target || !unitOwner || !writable(target, unitOwner, unitLabels) ||
      chosenUnit(current.control, current.units)) return halfway;
    if (element instanceof HTMLInputElement) {
      element.click();
    } else if (current.control.kind === 'select') {
      const { select } = current.control;
      setSelectedIndex.call(select, element.index);
      select.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    if (!saved.question.isConnected || chosenUnit(current.control, current.units) !== unit.id) return halfway;
  }

  // Read the question back: the same controls, the proposed number, and the proposed or the user's own unit.
  const after = readParts(saved.question, host);
  const kept = !('error' in after) && after.box === box && box.value === answer.number && sameControl(after.control, current.control) &&
    sameElements(after.units.map(({ element }) => element), current.units.map(({ element }) => element)) && after.filled === unit.id;
  return kept ? { ok: true, keptUnit: !!current.filled } : { ok: false, message: 'После заполнения вопрос выглядит иначе. Проверьте ответ' };
}
