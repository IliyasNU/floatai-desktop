import { SELECT_SPEC_HEADER, type Selection, type SelectSpec } from '../shared/answerReply';
import { domProbe, extractSelectedContent, normalizeExtracted, type SelectedImage } from './extract';
import { sameSelectedImages } from './selectionImages';

/**
 * Moodle matching questions with a drop-down list in each row: "Matching" (`qtype_match`) and "Random short-answer
 * matching" (`qtype_randomsamatch`, which uses the same renderer). Moodle marks the question type on `.que`.
 *
 * qtype_match markup (question/type/match/renderer.php, checked on Moodle 4.5):
 * - the shared condition: `.qtext`;
 * - the rows: `.ablock > table.answer > tbody > tr`, each with the row text in `td.text` (id `…_sub{N}_itemtext`)
 *   and `td.control` holding a hidden label and `select.custom-select` named `q{usage}:{slot}_sub{N}`;
 * - each select names its row text in `aria-describedby` (the first one also names `.qtext`);
 * - the first option is the placeholder "Choose…" with value "0". Moodle saves the select value when the attempt form
 *   is submitted, for example by "Next page". Option values are choice keys in a shuffled order: FloatAI never reads
 *   meaning into them and uses them only to tell options apart.
 *
 * Other questions with drop-down lists need other logic, so FloatAI names them and fills nothing.
 */
const MATCH_TYPES = ['match', 'randomsamatch'];
const UNSUPPORTED: Record<string, string> = {
  gapselect: 'Выбор пропущенных слов',
  multianswer: 'Вложенные ответы (Cloze)',
};
/** Numeric questions may show a list of units next to the number box. FloatAI fills only the box, as before. */
const UNIT_TYPES = ['numerical', 'calculated', 'calculatedsimple'];
const QUESTION = '.que';
const CONDITION = '.qtext';
const QUESTION_CHROME = '.info, .im-controls, .outcome, .feedback, .history, .validationerror, .questionflag';
const HIDDEN = '[hidden], [inert], [aria-hidden="true"]';
const ROW_TEXT = 'td.text';
/** Values of the "Choose…" placeholder: Moodle's "0" for matching, and the empty value most lists use. */
const PLACEHOLDER_VALUES = ['0', ''];
const MAX_ROWS = 60;
const MAX_OPTIONS = 100;

export type SelectQuestionKind = { kind: 'match' } | { kind: 'unsupported'; message: string } | null;

function isVisible(element: Element): boolean {
  return element.getClientRects().length > 0 && getComputedStyle(element).visibility === 'visible' &&
    !element.closest(HIDDEN) && !domProbe().isHiddenSubtree(element);
}

const questionLists = (question: Element): HTMLSelectElement[] =>
  Array.from(question.querySelectorAll('select')).filter((select) => !select.closest(QUESTION_CHROME));

/**
 * Whether a Moodle question is a matching question FloatAI fills, another question with drop-down lists that it does
 * not fill, or neither. The type comes from Moodle's class on `.que`, never from the lists alone: the page also has
 * navigation and other lists.
 */
export function selectQuestionKind(question: Element): SelectQuestionKind {
  if (MATCH_TYPES.some((type) => question.classList.contains(type))) return { kind: 'match' };
  const type = Object.keys(UNSUPPORTED).find((name) => question.classList.contains(name));
  const lists = questionLists(question).filter(isVisible);
  if (type === 'gapselect' || (type && lists.length)) {
    return { kind: 'unsupported', message: `FloatAI не заполняет вопросы типа «${UNSUPPORTED[type]}». Ответьте вручную` };
  }
  if (!lists.length || UNIT_TYPES.some((name) => question.classList.contains(name))) return null;
  return { kind: 'unsupported', message: 'FloatAI не знает этот тип вопроса с выпадающими списками. Ответьте вручную' };
}

/** The row text a click or selection may name: `td.text` of a row in a matching question. */
export function matchRowText(target: Element): Element | null {
  const cell = target.closest(ROW_TEXT);
  const question = cell?.closest(QUESTION);
  if (!cell || !question || !cell.closest('table.answer') || selectQuestionKind(question)?.kind !== 'match') return null;
  return cell;
}

export interface SelectRow {
  /** R1, R2, … in the order of the rows on the page. */
  id: string;
  cell: Element;
  select: HTMLSelectElement;
  placeholder: HTMLOptionElement;
  /** Options the user can pick, with their IDs for the whole question. */
  options: { id: string; option: HTMLOptionElement }[];
  /** Every option element of the list, to notice a list the page rebuilt. */
  all: HTMLOptionElement[];
  /** The select value when FloatAI read it. */
  value: string;
  /** The option the user already chose. */
  filled?: string;
  text: string;
}

export interface SelectMatchQuestion {
  question: Element;
  rows: SelectRow[];
  options: { id: string; text: string }[];
  /** The condition, then the JSON description of rows and options, as sent to the provider. */
  text: string;
  images: SelectedImage[];
  hiddenExcluded: boolean;
}

type ReadError = { error: string };

const label = (option: HTMLOptionElement): string => normalizeExtracted(option.text).replace(/\s+/g, ' ');
const sameLabel = (a: string, b: string): boolean => a.toLocaleLowerCase() === b.toLocaleLowerCase();

function available(option: HTMLOptionElement): boolean {
  const group = option.parentElement instanceof HTMLOptGroupElement ? option.parentElement : null;
  return !option.disabled && !option.hidden && !group?.disabled && !group?.hidden && !option.closest(HIDDEN) &&
    getComputedStyle(option).display !== 'none';
}

/** The row text of a list: its own table row, which must agree with the text that `aria-describedby` names. */
function rowCell(select: HTMLSelectElement, question: Element, table: Element): Element | ReadError {
  const row = select.closest('tr');
  const own = row && table.contains(row) ? Array.from(row.children).filter((cell) => cell.matches(ROW_TEXT)) : [];
  if (own.length > 1) return { error: 'Не удалось связать список с текстом строки. Ответьте вручную' };
  // The first list also names the shared condition, which sits outside the table.
  const described = (select.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean)
    .map((id) => document.getElementById(id))
    .filter((el): el is HTMLElement => !!el && question.contains(el) && table.contains(el) && el.matches(ROW_TEXT));
  if (described.length > 1) return { error: 'Не удалось связать список с текстом строки. Ответьте вручную' };
  const [cell] = own;
  const [named] = described;
  if (cell && named && cell !== named) return { error: 'Не удалось связать список с текстом строки. Ответьте вручную' };
  const found = cell ?? named;
  if (!found || found.contains(select)) return { error: 'Не удалось связать список с текстом строки. Ответьте вручную' };
  return found;
}

const skip = (host: HTMLElement) => (el: Element): boolean =>
  el === host || el.matches(`input, textarea, select, button, ${HIDDEN}, ${QUESTION_CHROME}`) ||
  (el instanceof HTMLElement && el.isContentEditable);

/** The rows, lists and current answers of a matching question, without the "everything is filled" check. */
function readRows(question: Element, host: HTMLElement): Omit<SelectMatchQuestion, 'text'> & { condition: string } | ReadError {
  const conditions = question.querySelectorAll(CONDITION);
  const condition = conditions[0];
  if (conditions.length !== 1 || !condition || question.querySelector(QUESTION) || question.parentElement?.closest(QUESTION)) {
    return { error: 'Не удалось определить условие вопроса: структура неоднозначна. Ответьте вручную' };
  }
  const tables = question.querySelectorAll('table.answer');
  const table = tables[0];
  const lists = questionLists(question);
  if (tables.length !== 1 || !table || !lists.length) return { error: 'Не найдены строки вопроса на сопоставление. Ответьте вручную' };
  if (lists.some((select) => !table.contains(select))) return { error: 'В вопросе есть списки вне строк сопоставления. Ответьте вручную' };
  if (lists.length > MAX_ROWS) return { error: 'В вопросе слишком много строк. Ответьте вручную' };
  if (lists.every((select) => select.disabled)) return { error: 'Вопрос открыт только для просмотра' };
  if (lists.some((select) => select.disabled || select.multiple)) return { error: 'Часть списков недоступна. Ответьте вручную' };
  if (lists.some((select) => !isVisible(select))) return { error: 'Списки скрыты или заменены другим элементом. Ответьте вручную' };

  const skipped = skip(host);
  const range = document.createRange();
  range.selectNodeContents(condition);
  const head = extractSelectedContent(range, skipped);
  const images = [...head.images];
  let hiddenExcluded = head.hiddenExcluded;
  const ids = new Map<string, { id: string; text: string }>();
  const rows: SelectRow[] = [];
  const cells = new Set<Element>();

  for (const [index, select] of lists.entries()) {
    const n = index + 1;
    const cell = rowCell(select, question, table);
    if ('error' in cell) return cell;
    if (cells.has(cell)) return { error: 'Не удалось связать список с текстом строки. Ответьте вручную' };
    cells.add(cell);

    const all = Array.from(select.options);
    const placeholder = all[0];
    if (!placeholder || !PLACEHOLDER_VALUES.includes(placeholder.value)) {
      return { error: `В списке строки ${n} нет пустого варианта «Выбрать». Ответьте вручную` };
    }
    const values = all.map(({ value }) => value);
    if (new Set(values).size !== values.length || values.slice(1).some((value) => PLACEHOLDER_VALUES.includes(value))) {
      return { error: `Варианты в списке строки ${n} неоднозначны. Ответьте вручную` };
    }
    const offered = all.slice(1).filter(available);
    if (!offered.length) return { error: `В списке строки ${n} нет доступных вариантов. Ответьте вручную` };
    if (offered.length > MAX_OPTIONS) return { error: 'В списке слишком много вариантов. Ответьте вручную' };
    const options: SelectRow['options'] = [];
    for (const option of offered) {
      const text = label(option);
      if (!text) return { error: `У варианта в строке ${n} нет текста. Ответьте вручную` };
      const twin = options.find(({ option: other }) => sameLabel(label(other), text));
      if (twin) return { error: `В списке строки ${n} вариант «${text.slice(0, 40)}» повторяется. Ответьте вручную` };
      const key = `${option.value}\u0000${text}`;
      let entry = ids.get(key);
      if (!entry) {
        entry = { id: `O${ids.size + 1}`, text };
        ids.set(key, entry);
      }
      options.push({ id: entry.id, option });
    }

    const current = select.selectedIndex >= 0 ? all[select.selectedIndex] : undefined;
    let filled: string | undefined;
    if (!current) return { error: `В списке строки ${n} ничего не выбрано. Ответьте вручную` };
    if (current !== placeholder) {
      filled = options.find(({ option }) => option === current)?.id;
      if (!filled) return { error: `В строке ${n} выбран недоступный вариант. Ответьте вручную` };
    }

    const part = document.createRange();
    part.selectNodeContents(cell);
    const content = extractSelectedContent(part, skipped, images.length + 1);
    images.push(...content.images);
    hiddenExcluded ||= content.hiddenExcluded;
    const text = normalizeExtracted(content.text).replace(/\s+/g, ' ');
    if (!text) return { error: `У строки ${n} нет текста. Ответьте вручную` };
    rows.push({ id: `R${n}`, cell, select, placeholder, options, all, value: select.value, filled, text });
  }
  return { question, rows, options: [...ids.values()], images, hiddenExcluded, condition: normalizeExtracted(head.text) };
}

/** One matching question with drop-down lists, as FloatAI sends it, or why FloatAI cannot fill it. */
export function readSelectMatch(question: Element, host: HTMLElement): SelectMatchQuestion | ReadError {
  const read = readRows(question, host);
  if ('error' in read) return read;
  if (read.rows.every((row) => row.filled)) return { error: 'Все списки уже заполнены. Измените ответ вручную' };
  const spec: SelectSpec = {
    rows: read.rows.map(({ id, text, options, filled }) => ({ id, text, options: options.map((option) => option.id), ...(filled ? { filled } : {}) })),
    options: read.options,
  };
  const { condition, ...rest } = read;
  const text = [condition, `${SELECT_SPEC_HEADER}\n${JSON.stringify(spec)}`].filter(Boolean).join('\n\n');
  return { ...rest, text };
}

const sameElements = <T>(a: readonly T[], b: readonly T[]): boolean => a.length === b.length && a.every((item, index) => item === b[index]);

/** The rows, lists, options and answers are the same elements with the same values as when FloatAI read them. */
function sameRows(saved: SelectRow[], current: SelectRow[]): boolean {
  return saved.length === current.length && saved.every((row, index) => {
    const now = current[index];
    return !!now && now.id === row.id && now.cell === row.cell && now.select === row.select && now.value === row.value &&
      now.filled === row.filled && sameElements(now.all, row.all) &&
      sameElements(now.options.map(({ option }) => option), row.options.map(({ option }) => option));
  });
}

/** The question, its lists and every chosen option are as they were when FloatAI read it. */
export function sameSelectMatch(saved: SelectMatchQuestion, current: SelectMatchQuestion): boolean {
  return saved.question === current.question && saved.text === current.text && sameSelectedImages(saved.images, current.images) &&
    sameRows(saved.rows, current.rows);
}

export type SelectApplyResult = { ok: true } | { ok: false; message: string };

const selectedIndex = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex')?.set;
/** The chosen option, read through `selectedIndex`: some DOM implementations keep `selectedOptions` stale. */
const chosen = (select: HTMLSelectElement): HTMLOptionElement | undefined => select.options[select.selectedIndex] ?? undefined;

/**
 * Chooses one option in each empty list of the question and lets the page know, the way a user's choice does: the list
 * gets `input` and `change` events that bubble to Moodle's handlers. Every row and option is checked against the page
 * before the first change. The lists the user already filled stay as they are. Reports success only after it has read
 * back every value, and stops as soon as the page changes or replaces a list.
 */
export function applySelectMatch(saved: SelectMatchQuestion, selections: Selection[], host: HTMLElement): SelectApplyResult {
  const changed = { ok: false as const, message: 'Вопрос или ответ на странице изменился' };
  const current = saved.question.isConnected ? readSelectMatch(saved.question, host) : null;
  if (!current || 'error' in current || !sameSelectMatch(saved, current)) return changed;
  const plan = selections.map(({ row, option }) => {
    const target = current.rows.find(({ id }) => id === row);
    return { row: target, option: target?.options.find(({ id }) => id === option)?.option };
  });
  const empty = current.rows.filter((row) => !row.filled);
  if (plan.some(({ row, option }) => !row || !option || row.filled) || new Set(plan.map(({ row }) => row)).size !== plan.length ||
    empty.some((row) => !plan.some((step) => step.row === row))) {
    return { ok: false, message: 'Сопоставление не подходит к вопросу' };
  }
  if (!selectedIndex) return { ok: false, message: 'Браузер не дал выбрать вариант' };

  let done = 0;
  const interrupted = (): SelectApplyResult => ({
    ok: false,
    message: done ? `Страница изменила списки во время заполнения: выбрано ${done} из ${plan.length}. Проверьте ответ` : 'Страница изменила список во время заполнения',
  });
  for (const step of plan) {
    const row = step.row!;
    const option = step.option!;
    const { select } = row;
    if (!select.isConnected || chosen(select) !== row.placeholder || !select.contains(option) || !available(option)) {
      return interrupted();
    }
    selectedIndex.call(select, option.index);
    select.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    select.dispatchEvent(new Event('change', { bubbles: true }));
    if (!saved.question.isConnected || !select.isConnected || chosen(select) !== option || select.value !== option.value) {
      return interrupted();
    }
    done++;
  }

  // Read the question back: the same lists, with the proposed options in the empty rows and the user's own elsewhere.
  const after = readRows(saved.question, host);
  const expected = new Map(plan.map(({ row, option }) => [row!.select, option!]));
  const kept = 'error' in after ? false : after.rows.length === current.rows.length && after.rows.every((row, index) => {
    const before = current.rows[index];
    if (!before || row.select !== before.select || row.cell !== before.cell || !sameElements(row.all, before.all)) return false;
    const option = expected.get(row.select);
    return option ? chosen(row.select) === option && row.value === option.value : row.value === before.value;
  });
  return kept ? { ok: true } : interrupted();
}
