import type { QuoteInfo, Turn } from './types';
import { parseEssay, quoteEssaySpec } from './essayReply';
import { parseCloze, quoteClozeSpec, type ClozeAnswer } from './clozeReply';
import { parseOrder, quoteOrderSpec } from './orderingReply';
import { parseMarkers, quoteMarkerSpec, type MarkerPlacement } from './markerReply';

/**
 * Why a model reply cannot answer the question on the page. The chat and the page use the same checks, so both say the
 * same thing about one reply.
 * - `refusal`, `truncated`, `empty`: what the provider returned. Nothing was parsed.
 * - `no_answer`: the model said it cannot answer, for example `{"answer":null}`.
 * - `bad_format`: the reply is not the JSON the instruction asked for.
 * - `invalid_option`: the JSON names an option, place, or item that the question does not have, or breaks its rules.
 */
export type ReplyProblem = 'refusal' | 'truncated' | 'empty' | 'no_answer' | 'bad_format' | 'invalid_option';

export type Parsed<T> =
  | { ok: true; value: T }
  | { ok: false; problem: ReplyProblem; detail?: string; reason?: string };

const fail = <T>(problem: ReplyProblem, detail?: string, reason?: string): Parsed<T> => ({ ok: false, problem, detail, reason });

/** The heading before the numbered options of a Moodle question. */
export const QUESTION_CHOICES_HEADER = 'Варианты ответа:';
/** The heading before the JSON description of a drag-and-drop question. */
export const MATCH_SPEC_HEADER = 'Места и элементы (JSON):';

export function questionChoiceLine(number: number, label: string): string {
  return `Вариант ${number}: ${label}`;
}

const REASON_MAX = 300;

/**
 * The JSON object of a reply. The whole reply must be one object. One ```json fence around it and a leading
 * <think>…</think> block, which some reasoning models put into the content, are allowed. Prose around the JSON is not.
 */
export function readReplyObject(raw: string): Record<string, unknown> | null {
  let text = raw.trim().replace(/^<think>[\s\S]*?<\/think>\s*/i, '');
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  if (fence) text = fence[1] ?? '';
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function reasonOf(reply: Record<string, unknown>): string | undefined {
  const reason = reply.reason;
  if (typeof reason !== 'string') return undefined;
  const text = reason.replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  return text.length > REASON_MAX ? `${text.slice(0, REASON_MAX - 1)}…` : text;
}

/** Problems that come from the provider, before any parsing. */
export function providerProblem(turn: Pick<Turn, 'answer' | 'refusal' | 'truncated'>): ReplyProblem | null {
  if (turn.refusal) return 'refusal';
  if (turn.truncated) return 'truncated';
  if (!turn.answer?.trim()) return 'empty';
  return null;
}

const normalize = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase();
/** Moodle prints "a. ", "b) " or "1. " before an option. */
const withoutNumbering = (label: string): string => label.replace(/^\s*(?:[a-zа-я]|\d{1,2})[.)]\s+/i, '');

/** The option labels of a quote built by the Moodle question reader, in order. Empty if the quote has none. */
export function quoteOptions(quote: string): string[] {
  const lines = quote.split('\n');
  const start = lines.lastIndexOf(QUESTION_CHOICES_HEADER);
  if (start < 0) return [];
  const options: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const match = /^Вариант (\d+): (.*)$/.exec(line);
    if (!match || Number(match[1]) !== options.length + 1) break;
    options.push(match[2] ?? '');
  }
  return options;
}

/** The option a label names: the same text, with or without the printed letter or number. */
function optionByLabel(options: string[], text: string): number | null {
  const wanted = normalize(text);
  if (!wanted) return null;
  const same = (label: string): boolean => normalize(label) === wanted || normalize(withoutNumbering(label)) === wanted;
  const found = options.flatMap((label, index) => (same(label) ? [index + 1] : []));
  return found.length === 1 ? (found[0] ?? null) : null;
}

/** The option whose label holds the image marker. Condition images and shared markers do not count. */
function optionByImage(options: string[], marker: string): number | null {
  const found = options.flatMap((label, index) => (label.includes(marker) ? [index + 1] : []));
  return found.length === 1 ? (found[0] ?? null) : null;
}

/**
 * A reply to QUESTION_CHOICE_INSTRUCTION: the number of one of `options`, 1-based.
 * The model may also name an option by its exact label or by the marker of an image inside it.
 */
export function parseQuestionChoice(raw: string, options: string[]): Parsed<number> {
  const reply = readReplyObject(raw);
  if (!reply) return fail('bad_format', 'ответ не является JSON-объектом');
  if (!('answer' in reply)) return fail('bad_format', 'в JSON нет поля answer');
  const { answer } = reply;
  if (answer === null) return fail('no_answer', undefined, reasonOf(reply));
  const count = options.length;
  const inRange = (n: number): Parsed<number> => n >= 1 && n <= count
    ? { ok: true, value: n }
    : fail('invalid_option', `номер ${n}, а вариантов ${count}`);
  if (typeof answer === 'number') {
    return Number.isSafeInteger(answer) ? inRange(answer) : fail('bad_format', 'номер варианта не целый');
  }
  if (typeof answer !== 'string') return fail('bad_format', 'answer не число и не строка');
  const text = answer.trim();
  if (!text) return fail('bad_format', 'answer пустой');
  const numbered = /^(?:Вариант\s+)?(\d{1,3})(?:\s*[.):]\s*(.*))?$/i.exec(text);
  if (numbered) {
    const number = Number(numbered[1]);
    const label = numbered[2]?.trim();
    const range = inRange(number);
    // "3. Category B" must name option 3 itself, so a number and a label that disagree pick nothing.
    if (!range.ok || !label) return range;
    const option = options[number - 1] ?? '';
    return optionByLabel([option], label) || normalize(option).includes(normalize(label))
      ? range
      : fail('invalid_option', `номер ${number} не совпадает с текстом варианта`);
  }
  if (/^\[[^\]\n]{1,40} \d{1,3}\]$/.test(text)) {
    const number = optionByImage(options, text);
    return number ? { ok: true, value: number } : fail('invalid_option', `изображение ${text} не относится к одному варианту`);
  }
  const number = optionByLabel(options, text);
  return number ? { ok: true, value: number } : fail('invalid_option', `варианта «${text.slice(0, 60)}» нет среди предложенных`);
}

/** A reply to MULTIPLE_CHOICE_INSTRUCTION: distinct option numbers, 1-based, in the order the model gave them. */
export function parseMultipleChoice(raw: string, count: number): Parsed<number[]> {
  const reply = readReplyObject(raw);
  if (!reply) return fail('bad_format', 'ответ не является JSON-объектом');
  if (!('answers' in reply)) return fail('bad_format', 'в JSON нет поля answers');
  const { answers } = reply;
  if (answers === null || (Array.isArray(answers) && answers.length === 0)) return fail('no_answer', undefined, reasonOf(reply));
  if (!Array.isArray(answers) || !answers.every((n: unknown) => Number.isSafeInteger(n))) {
    return fail('bad_format', 'answers должен быть массивом целых номеров');
  }
  const numbers = answers as number[];
  const outside = numbers.find((n) => n < 1 || n > count);
  if (outside !== undefined) return fail('invalid_option', `номер ${outside}, а вариантов ${count}`);
  if (new Set(numbers).size !== numbers.length) return fail('invalid_option', 'номер повторяется');
  return { ok: true, value: numbers };
}

/** A reply to CHOICE_HINT_INSTRUCTION: the text of one option, which the page then looks for in the selection. */
export function parseChoiceText(raw: string): Parsed<string> {
  const reply = readReplyObject(raw);
  if (!reply) return fail('bad_format', 'ответ не является JSON-объектом');
  if (!('answer' in reply)) return fail('bad_format', 'в JSON нет поля answer');
  const { answer } = reply;
  if (answer === null) return fail('no_answer', undefined, reasonOf(reply));
  if (typeof answer !== 'string') return fail('bad_format', 'answer не строка');
  const text = answer.trim();
  if (!text) return fail('bad_format', 'answer пустой');
  if (text.length > 2000) return fail('bad_format', 'answer длиннее 2000 символов');
  return { ok: true, value: text };
}

// ——— drag and drop ———

export interface MatchSlot {
  id: string;
  group: number;
  /** The item already in this place, which stays there. */
  filled?: string;
}

export interface MatchItem {
  id: string;
  group: number;
  text: string;
  /** Moodle "unlimited": the item can go into several places. */
  reusable: boolean;
}

export interface MatchSpec {
  slots: MatchSlot[];
  items: MatchItem[];
}

export type Match = { slot: string; item: string };

const ID = /^[A-Z]\d{1,3}$/;

/** The description of a drag-and-drop question inside a quote built by FloatAI, or null if the quote has none. */
export function quoteMatchSpec(quote: string): MatchSpec | null {
  const lines = quote.split('\n');
  const start = lines.lastIndexOf(MATCH_SPEC_HEADER);
  if (start < 0) return null;
  try {
    const value = JSON.parse(lines[start + 1] ?? '') as Partial<MatchSpec> | null;
    if (!value || !Array.isArray(value.slots) || !Array.isArray(value.items)) return null;
    const slots = value.slots.filter((slot): slot is MatchSlot =>
      !!slot && typeof slot.id === 'string' && ID.test(slot.id) && Number.isSafeInteger(slot.group) &&
      (slot.filled === undefined || (typeof slot.filled === 'string' && ID.test(slot.filled))));
    const items = value.items.filter((item): item is MatchItem =>
      !!item && typeof item.id === 'string' && ID.test(item.id) && Number.isSafeInteger(item.group) &&
      typeof item.text === 'string' && typeof item.reusable === 'boolean');
    if (slots.length !== value.slots.length || items.length !== value.items.length || !slots.length || !items.length) return null;
    return { slots, items };
  } catch {
    return null;
  }
}

/**
 * A reply to MATCH_INSTRUCTION: one item for every empty place. Checks every pair before anything on the page changes:
 * known places and items, the item's group, reuse of items that Moodle allows only once, and places already filled.
 */
export function parseMatch(raw: string, spec: MatchSpec): Parsed<Match[]> {
  const reply = readReplyObject(raw);
  if (!reply) return fail('bad_format', 'ответ не является JSON-объектом');
  if (!('matches' in reply)) return fail('bad_format', 'в JSON нет поля matches');
  const { matches } = reply;
  if (matches === null) return fail('no_answer', undefined, reasonOf(reply));
  if (!matches || typeof matches !== 'object' || Array.isArray(matches)) {
    return fail('bad_format', 'matches должен быть объектом {"место": "элемент"}');
  }
  const slots = new Map(spec.slots.map((slot) => [slot.id, slot]));
  const items = new Map(spec.items.map((item) => [item.id, item]));
  const used = new Map<string, number>();
  for (const slot of spec.slots) if (slot.filled) used.set(slot.filled, (used.get(slot.filled) ?? 0) + 1);
  const result: Match[] = [];
  for (const [slotId, itemId] of Object.entries(matches as Record<string, unknown>)) {
    const slot = slots.get(slotId);
    if (!slot) return fail('invalid_option', `места ${slotId.slice(0, 20)} нет в вопросе`);
    if (typeof itemId !== 'string') return fail('bad_format', `для места ${slotId} указан не идентификатор элемента`);
    const item = items.get(itemId);
    if (!item) return fail('invalid_option', `элемента ${itemId.slice(0, 20)} нет в вопросе`);
    if (slot.filled) {
      if (slot.filled === itemId) continue;
      return fail('invalid_option', `место ${slotId} уже заполнено`);
    }
    if (item.group !== slot.group) return fail('invalid_option', `элемент ${itemId} не подходит к месту ${slotId}`);
    used.set(itemId, (used.get(itemId) ?? 0) + 1);
    if (!item.reusable && (used.get(itemId) ?? 0) > 1) return fail('invalid_option', `элемент ${itemId} можно использовать только один раз`);
    result.push({ slot: slotId, item: itemId });
  }
  const missing = spec.slots.filter((slot) => !slot.filled && !result.some((match) => match.slot === slot.id)).map(({ id }) => id);
  if (missing.length) return fail('invalid_option', `не заполнены места ${missing.join(', ')}`);
  const order = spec.slots.map(({ id }) => id);
  return { ok: true, value: result.sort((a, b) => order.indexOf(a.slot) - order.indexOf(b.slot)) };
}

// ——— matching with drop-down lists ———

/** The heading before the JSON description of a matching question with drop-down lists. */
export const SELECT_SPEC_HEADER = 'Строки и варианты (JSON):';

export interface SelectSpecRow {
  id: string;
  text: string;
  /** IDs of the options this row's list offers, in the order the list shows them. */
  options: string[];
  /** The option the user already chose. The row stays as it is. */
  filled?: string;
}

export interface SelectSpecOption {
  id: string;
  text: string;
}

export interface SelectSpec {
  rows: SelectSpecRow[];
  options: SelectSpecOption[];
}

export type Selection = { row: string; option: string };

const ROW_ID = /^R\d{1,3}$/;
const OPTION_ID = /^O\d{1,3}$/;
const isString = (value: unknown): value is string => typeof value === 'string';

/** The description of a matching question with drop-down lists inside a quote built by FloatAI, or null if it has none. */
export function quoteSelectSpec(quote: string): SelectSpec | null {
  const lines = quote.split('\n');
  const start = lines.lastIndexOf(SELECT_SPEC_HEADER);
  if (start < 0) return null;
  try {
    const value = JSON.parse(lines[start + 1] ?? '') as Partial<SelectSpec> | null;
    if (!value || !Array.isArray(value.rows) || !Array.isArray(value.options) || !value.rows.length || !value.options.length) return null;
    const options = value.options.filter((option): option is SelectSpecOption =>
      !!option && isString(option.id) && OPTION_ID.test(option.id) && isString(option.text));
    const known = new Set(options.map(({ id }) => id));
    if (options.length !== value.options.length || known.size !== options.length) return null;
    const rows = value.rows.filter((row): row is SelectSpecRow =>
      !!row && isString(row.id) && ROW_ID.test(row.id) && isString(row.text) && Array.isArray(row.options) && row.options.length > 0 &&
      row.options.every((id) => isString(id) && known.has(id)) &&
      (row.filled === undefined || (isString(row.filled) && row.options.includes(row.filled))));
    if (rows.length !== value.rows.length || new Set(rows.map(({ id }) => id)).size !== rows.length) return null;
    return { rows, options };
  } catch {
    return null;
  }
}

const sample = (value: unknown): string => String(value).slice(0, 20);

/** How the replies of the list adapters name their targets: rows of a matching question or blanks of a passage. */
interface PairWords {
  /** The JSON key of the list, for example `selections`. */
  list: string;
  /** The key of the target ID in each entry, for example `rowId`. */
  key: string;
  /** «строки R9 нет», «варианта O3 нет в списке строки R1». */
  of: string;
  /** «строка R3 уже заполнена». */
  one: string;
  filled: string;
  twice: string;
  /** «не заполнены строки R1, R2». */
  many: string;
}

type PairTarget = { id: string; options: string[]; filled?: string };

/**
 * One option for every empty target: `{"<list>":[{"<key>":"R1","optionId":"O2"}, …]}`. Checks the whole reply before
 * anything on the page changes: the schema, known targets, options that the target's own list offers, no repeated or
 * extra targets, no targets the user already filled, and no missing targets. One option may serve several targets.
 */
function parsePairs(raw: string, targets: PairTarget[], words: PairWords): Parsed<{ target: string; option: string }[]> {
  const reply = readReplyObject(raw);
  if (!reply) return fail('bad_format', 'ответ не является JSON-объектом');
  if (!(words.list in reply)) return fail('bad_format', `в JSON нет поля ${words.list}`);
  const entries = reply[words.list];
  if (entries === null) return fail('no_answer', undefined, reasonOf(reply));
  if (!Array.isArray(entries)) return fail('bad_format', `${words.list} должен быть массивом`);
  const empty = targets.filter((target) => !target.filled).map(({ id }) => id);
  if (!entries.length && reasonOf(reply)) return fail('no_answer', undefined, reasonOf(reply));
  const byId = new Map(targets.map((target) => [target.id, target]));
  const result: { target: string; option: string }[] = [];
  for (const entry of entries as unknown[]) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return fail('bad_format', `элемент ${words.list} не объект`);
    const keys = Object.keys(entry);
    const id = (entry as Record<string, unknown>)[words.key];
    const { optionId } = entry as Record<string, unknown>;
    if (!isString(id) || !isString(optionId) || keys.length !== 2) {
      return fail('bad_format', `каждый элемент должен содержать только ${words.key} и optionId`);
    }
    const target = byId.get(id);
    if (!target) return fail('invalid_option', `${words.of} ${sample(id)} нет в вопросе`);
    if (target.filled) return fail('invalid_option', `${words.one} ${id} ${words.filled}`);
    if (result.some((pair) => pair.target === id)) return fail('invalid_option', `${words.one} ${id} ${words.twice}`);
    if (!target.options.includes(optionId)) return fail('invalid_option', `варианта ${sample(optionId)} нет в списке ${words.of} ${id}`);
    result.push({ target: id, option: optionId });
  }
  const missing = empty.filter((id) => !result.some((pair) => pair.target === id));
  if (missing.length) return fail('invalid_option', `не заполнены ${words.many} ${missing.join(', ')}`);
  const order = targets.map(({ id }) => id);
  return { ok: true, value: result.sort((a, b) => order.indexOf(a.target) - order.indexOf(b.target)) };
}

const ROW_WORDS: PairWords = {
  list: 'selections', key: 'rowId', of: 'строки', one: 'строка', filled: 'уже заполнена', twice: 'указана дважды', many: 'строки',
};

/**
 * A reply to SELECT_MATCH_INSTRUCTION: `{"selections":[{"rowId":"R1","optionId":"O2"}, …]}`, one entry for every row that
 * is still empty. See `parsePairs` for the checks.
 */
export function parseSelectMatch(raw: string, spec: SelectSpec): Parsed<Selection[]> {
  const parsed = parsePairs(raw, spec.rows, ROW_WORDS);
  return parsed.ok ? { ok: true, value: parsed.value.map(({ target, option }) => ({ row: target, option })) } : parsed;
}

// ——— missing words with drop-down lists ———

/** The heading before the JSON description of the blanks of a "Select missing words" question. */
export const GAP_SPEC_HEADER = 'Пропуски и варианты (JSON):';

export interface GapSpecBlank {
  /** B1, B2, … as marked in the passage. */
  id: string;
  /** IDs of the options this blank's list offers, in the order the list shows them. */
  options: string[];
  /** The option the user already chose. The blank stays as it is. */
  filled?: string;
}

export interface GapSpec {
  blanks: GapSpecBlank[];
  options: SelectSpecOption[];
}

export type GapAnswer = { blank: string; option: string };

const BLANK_ID = /^B\d{1,3}$/;

/** The description of the blanks of a "Select missing words" question inside a quote built by FloatAI, or null. */
export function quoteGapSpec(quote: string): GapSpec | null {
  const lines = quote.split('\n');
  const start = lines.lastIndexOf(GAP_SPEC_HEADER);
  if (start < 0) return null;
  try {
    const value = JSON.parse(lines[start + 1] ?? '') as Partial<GapSpec> | null;
    if (!value || !Array.isArray(value.blanks) || !Array.isArray(value.options) || !value.blanks.length || !value.options.length) return null;
    const options = value.options.filter((option): option is SelectSpecOption =>
      !!option && isString(option.id) && OPTION_ID.test(option.id) && isString(option.text));
    const known = new Set(options.map(({ id }) => id));
    if (options.length !== value.options.length || known.size !== options.length) return null;
    const blanks = value.blanks.filter((blank): blank is GapSpecBlank =>
      !!blank && isString(blank.id) && BLANK_ID.test(blank.id) && Array.isArray(blank.options) && blank.options.length > 0 &&
      blank.options.every((id) => isString(id) && known.has(id)) && new Set(blank.options).size === blank.options.length &&
      (blank.filled === undefined || (isString(blank.filled) && blank.options.includes(blank.filled))));
    if (blanks.length !== value.blanks.length || new Set(blanks.map(({ id }) => id)).size !== blanks.length) return null;
    return { blanks, options };
  } catch {
    return null;
  }
}

const BLANK_WORDS: PairWords = {
  list: 'blanks', key: 'blankId', of: 'пропуска', one: 'пропуск', filled: 'уже заполнен', twice: 'указан дважды', many: 'пропуски',
};

/**
 * A reply to GAP_SELECT_INSTRUCTION: `{"blanks":[{"blankId":"B1","optionId":"O2"}, …]}`, one entry for every empty blank,
 * each with an option from that blank's own list. See `parsePairs` for the checks.
 */
export function parseGapSelect(raw: string, spec: GapSpec): Parsed<GapAnswer[]> {
  const parsed = parsePairs(raw, spec.blanks, BLANK_WORDS);
  return parsed.ok ? { ok: true, value: parsed.value.map(({ target, option }) => ({ blank: target, option })) } : parsed;
}

// ——— a number with a separate unit control ———

/** The heading before the JSON list of units of a numerical or calculated question. */
export const UNIT_SPEC_HEADER = 'Единицы измерения (JSON):';

export interface UnitSpec {
  /** The units the question offers, in page order. */
  units: SelectSpecOption[];
  /** Where the unit control stands on the page: before or after the number box. */
  unitPosition: 'before' | 'after';
  /** The unit the user already chose. The reply must keep it. */
  filled?: string;
}

export type NumberUnit = { number: string; unit: string };

const UNIT_ID = /^U\d{1,2}$/;
/**
 * A number as Moodle's numerical answer reads it (question/type/numerical/questiontype.php, apply_units): an optional
 * sign, digits with a point as the decimal separator, and an optional exponent. No thousands separators, spaces, units or
 * currency signs. A comma is refused: in "1,250" it may separate decimals or thousands.
 */
export const PLAIN_NUMBER = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const NUMBER_MAX = 40;

/** The list of units inside a quote built by FloatAI, or null if the quote has none. */
export function quoteUnitSpec(quote: string): UnitSpec | null {
  const lines = quote.split('\n');
  const start = lines.lastIndexOf(UNIT_SPEC_HEADER);
  if (start < 0) return null;
  try {
    const value = JSON.parse(lines[start + 1] ?? '') as Partial<UnitSpec> | null;
    if (!value || !Array.isArray(value.units) || !value.units.length) return null;
    const units = value.units.filter((unit): unit is SelectSpecOption =>
      !!unit && isString(unit.id) && UNIT_ID.test(unit.id) && isString(unit.text) && !!unit.text);
    const known = new Set(units.map(({ id }) => id));
    if (units.length !== value.units.length || known.size !== units.length) return null;
    if (value.unitPosition !== 'before' && value.unitPosition !== 'after') return null;
    if (value.filled !== undefined && !(isString(value.filled) && known.has(value.filled))) return null;
    return { units, unitPosition: value.unitPosition, ...(value.filled ? { filled: value.filled } : {}) };
  } catch {
    return null;
  }
}

/**
 * A reply to UNIT_INSTRUCTION: `{"number":"12.5","unitId":"U2"}`. The number may also be a JSON number. Checks the whole
 * reply before anything on the page changes: only these keys (and an optional reason), a plain number, a unit from the
 * question's own list, and the unit the user already chose, if any.
 */
export function parseNumberUnit(raw: string, spec: UnitSpec): Parsed<NumberUnit> {
  const reply = readReplyObject(raw);
  if (!reply) return fail('bad_format', 'ответ не является JSON-объектом');
  if (!('number' in reply)) return fail('bad_format', 'в JSON нет поля number');
  if (reply.number === null) return fail('no_answer', undefined, reasonOf(reply));
  const extra = Object.keys(reply).find((key) => key !== 'number' && key !== 'unitId' && key !== 'reason');
  if (extra !== undefined) return fail('bad_format', `лишнее поле ${sample(extra)}`);
  const { number, unitId } = reply;
  let text: string;
  if (typeof number === 'number') {
    if (!Number.isFinite(number)) return fail('bad_format', 'number не конечное число');
    text = String(number);
  } else if (isString(number)) {
    text = number.trim().replace(/^−/, '-');
  } else {
    return fail('bad_format', 'number должен быть числом или строкой с числом');
  }
  if (!text || text.length > NUMBER_MAX || !PLAIN_NUMBER.test(text)) {
    return fail('bad_format', `«${text.slice(0, 20)}» не число с точкой в качестве десятичного разделителя`);
  }
  if (!isString(unitId)) return fail('bad_format', 'в JSON нет идентификатора единицы unitId');
  if (!spec.units.some(({ id }) => id === unitId)) return fail('invalid_option', `единицы ${sample(unitId)} нет в вопросе`);
  if (spec.filled && unitId !== spec.filled) return fail('invalid_option', `пользователь уже выбрал единицу ${spec.filled}`);
  return { ok: true, value: { number: text, unit: unitId } };
}

/** The answer as the page shows it: the unit before or after the number. */
export function numberWithUnit(number: string, unit: string, position: UnitSpec['unitPosition']): string {
  return position === 'before' ? `${unit} ${number}` : `${number} ${unit}`;
}

// ——— text boxes ———

/**
 * The reply contract of an automatic answer for the text box of a question (`fieldAnswer`): one JSON object.
 * - `{"answer":"…"}`: the exact text for the box. It may itself be JSON, code or quoted text when the task asks for it:
 *   it is a JSON string, so nothing in it is read as the contract.
 * - `{"answer":null,"reason":"…"}`: the model cannot answer.
 * A mixed reply (`fieldReply: 'mixed'`) is `{"text":"…","choices":[…]}`, and `{"text":null,"choices":[],"reason":"…"}`
 * when the model cannot answer. A plain draft for a box without a question has no contract: its text is the draft.
 * The quote records the contract it was asked with, so a turn saved before it existed is read as before.
 */
export const FIELD_REPLY_CONTRACT = 'field-json-1';
/** No box FloatAI fills takes more than this. Moodle's own limits are lower. */
const FIELD_ANSWER_MAX = 20000;

/** Whether a quote asked for the JSON contract of a text box. */
export function hasFieldContract(quote: QuoteInfo | undefined): boolean {
  return !!quote?.fieldReply && (quote.fieldReply === 'mixed' || quote.replyContract === FIELD_REPLY_CONTRACT);
}

/** A reply to the field contract: the text for the box. */
export function parseFieldAnswer(raw: string): Parsed<string> {
  const reply = readReplyObject(raw);
  if (!reply) return fail('bad_format', 'ответ не является JSON-объектом');
  if (!('answer' in reply)) return fail('bad_format', 'в JSON нет поля answer');
  const { answer } = reply;
  if (answer === null) return fail('no_answer', undefined, reasonOf(reply));
  const text = typeof answer === 'number' && Number.isFinite(answer) ? String(answer) : answer;
  if (typeof text !== 'string') return fail('bad_format', 'answer не строка');
  if (!text.trim()) return fail('bad_format', 'answer пустой');
  if (text.length > FIELD_ANSWER_MAX) return fail('bad_format', `answer длиннее ${FIELD_ANSWER_MAX} символов`);
  return { ok: true, value: text };
}

/** The heading before the option groups of a box with radio questions next to it (see readFieldContext). */
export const FIELD_GROUPS_HEADER = 'Варианты по группам:';

/** How many options each group of a mixed quote has, in order. Empty if the quote has no groups. */
export function quoteGroupSizes(quote: string): number[] {
  const lines = quote.split('\n');
  const start = lines.lastIndexOf(FIELD_GROUPS_HEADER);
  if (start < 0) return [];
  const sizes: number[] = [];
  for (const line of lines.slice(start + 1)) {
    const group = /^Группа (\d+):/.exec(line);
    if (group) {
      if (Number(group[1]) !== sizes.length + 1) return [];
      sizes.push(0);
      continue;
    }
    const option = /^(\d+)\. /.exec(line);
    const last = sizes.length - 1;
    if (option && last >= 0 && Number(option[1]) === (sizes[last] ?? 0) + 1) sizes[last] = (sizes[last] ?? 0) + 1;
  }
  return sizes;
}

/** A mixed reply: the text for the box and one option number per group, checked against the groups of the quote. */
export function parseMixedField(raw: string, groups: number[]): Parsed<{ text: string; choices: number[] }> {
  const reply = readReplyObject(raw);
  if (!reply) return fail('bad_format', 'ответ не является JSON-объектом');
  if (!('text' in reply)) return fail('bad_format', 'в JSON нет поля text');
  const { text, choices } = reply;
  if (text === null || (Array.isArray(choices) && !choices.length && groups.length && reasonOf(reply))) {
    return fail('no_answer', undefined, reasonOf(reply));
  }
  if (typeof text !== 'string' || !text.trim()) return fail('bad_format', 'text должен быть непустой строкой');
  if (text.length > FIELD_ANSWER_MAX) return fail('bad_format', `text длиннее ${FIELD_ANSWER_MAX} символов`);
  if (!Array.isArray(choices) || !choices.every((n: unknown) => Number.isSafeInteger(n))) {
    return fail('bad_format', 'choices должен быть массивом целых номеров');
  }
  const numbers = choices as number[];
  if (numbers.length !== groups.length) {
    return numbers.length ? fail('invalid_option', `номеров ${numbers.length}, а групп ${groups.length}`) : fail('no_answer', undefined, reasonOf(reply));
  }
  const outside = numbers.findIndex((n, i) => n < 1 || n > (groups[i] ?? 0));
  if (outside >= 0) return fail('invalid_option', `в группе ${outside + 1} нет варианта ${numbers[outside]}`);
  return { ok: true, value: { text, choices: numbers } };
}

// ——— one reply, as the chat and the page read it ———

export type QuestionReply =
  | { kind: 'choice'; number: number; label: string }
  | { kind: 'multiple'; options: { number: number; label: string }[] }
  | { kind: 'text'; text: string }
  /** The text for a box and, in a mixed reply, one option number per group. `draft`: a plain draft without a contract. */
  | { kind: 'field'; text: string; choices: number[]; draft: boolean }
  | { kind: 'match'; matches: (Match & { label: string })[] }
  | { kind: 'select'; selections: (Selection & { rowText: string; label: string })[] }
  | { kind: 'gapselect'; answers: (GapAnswer & { label: string })[] }
  | { kind: 'cloze'; answers: ClozeAnswer[]; lines: string[] }
  | { kind: 'ordering'; order: string[]; lines: string[] }
  | { kind: 'essay'; text: string }
  | { kind: 'markers'; placements: MarkerPlacement[]; lines: string[] }
  | { kind: 'unit'; number: string; unit: string; label: string; unitPosition: UnitSpec['unitPosition'] };

/** Whether the quote asked the model to answer a question on the page (and not to explain or translate a passage). */
export function isQuestionQuote(quote: QuoteInfo | undefined): boolean {
  return !!quote && (!!quote.choiceHint || !!quote.fieldAnswer || quote.fieldReply === 'mixed');
}

/**
 * Reads the reply of a finished turn that asked for a choice. `null` for other turns. The quote text is what the model
 * saw, so it is also the list of options the reply is checked against.
 */
export function readQuestionReply(turn: Turn): Parsed<QuestionReply> | null {
  const quote = turn.quote;
  if (turn.status !== 'done' || !quote || (!quote.choiceHint && !quote.fieldReply)) return null;
  const problem = providerProblem(turn);
  if (problem) return fail(problem);
  const raw = turn.answer ?? '';
  if (quote.fieldReply === 'mixed') {
    const parsed = parseMixedField(raw, quoteGroupSizes(quote.text));
    return parsed.ok ? { ok: true, value: { kind: 'field', ...parsed.value, draft: false } } : parsed;
  }
  if (quote.fieldReply) {
    if (!hasFieldContract(quote)) return { ok: true, value: { kind: 'field', text: raw, choices: [], draft: true } };
    const parsed = parseFieldAnswer(raw);
    return parsed.ok ? { ok: true, value: { kind: 'field', text: parsed.value, choices: [], draft: false } } : parsed;
  }
  if (quote.choiceHint === 'essay') {
    const spec = quoteEssaySpec(quote.text);
    if (!spec) return fail('invalid_option', 'не найдены требования к эссе');
    const parsed = parseEssay(raw, spec);
    return parsed.ok ? { ok: true, value: { kind: 'essay', text: parsed.value } } : parsed;
  }
  if (quote.choiceHint === 'markers') {
    const spec = quoteMarkerSpec(quote.text);
    if (!spec) return fail('invalid_option', 'не найден список маркеров');
    const parsed = parseMarkers(raw, spec);
    if (!parsed.ok) return parsed;
    return { ok: true, value: { kind: 'markers', placements: parsed.value, lines: parsed.value.map((p) =>
      `${spec.markers.find((m) => m.id === p.markerId)?.text ?? p.markerId}: ${p.points.map((a) => `(${(a.x * 100).toFixed(1)}%, ${(a.y * 100).toFixed(1)}%)`).join(', ') || 'не используется'}`) } };
  }
  if (quote.choiceHint === 'ordering') {
    const spec = quoteOrderSpec(quote.text);
    if (!spec) return fail('invalid_option', 'не найден список элементов Ordering');
    const parsed = parseOrder(raw, spec);
    if (!parsed.ok) return parsed;
    return { ok: true, value: { kind: 'ordering', order: parsed.value,
      lines: parsed.value.map((id, i) => `${i + 1}. ${spec.items.find((item) => item.id === id)?.text ?? ''}`) } };
  }
  if (quote.choiceHint === 'cloze') {
    const spec = quoteClozeSpec(quote.text);
    if (!spec) return fail('invalid_option', 'в вопросе не найдены части Cloze');
    const parsed = parseCloze(raw, spec);
    if (!parsed.ok) return parsed;
    return { ok: true, value: { kind: 'cloze', answers: parsed.value, lines: parsed.value.map((a) =>
      `[${a.partId}] → ${'value' in a ? a.value : a.optionIds.map((id) => spec.parts.find((p) => p.id === a.partId)?.options?.find((o) => o.id === id)?.text ?? '').join(', ')}`) } };
  }
  if (quote.choiceHint === 'question') {
    const options = quoteOptions(quote.text);
    if (!options.length) return fail('invalid_option', 'в вопросе не найдены варианты');
    const parsed = parseQuestionChoice(raw, options);
    return parsed.ok ? { ok: true, value: { kind: 'choice', number: parsed.value, label: options[parsed.value - 1] ?? '' } } : parsed;
  }
  if (quote.choiceHint === 'multiple') {
    const options = quoteOptions(quote.text);
    if (!options.length) return fail('invalid_option', 'в вопросе не найдены варианты');
    const parsed = parseMultipleChoice(raw, options.length);
    return parsed.ok
      ? { ok: true, value: { kind: 'multiple', options: parsed.value.map((number) => ({ number, label: options[number - 1] ?? '' })) } }
      : parsed;
  }
  if (quote.choiceHint === 'match') {
    const spec = quoteMatchSpec(quote.text);
    if (!spec) return fail('invalid_option', 'в вопросе не найдено описание мест и элементов');
    const parsed = parseMatch(raw, spec);
    if (!parsed.ok) return parsed;
    const labels = new Map(spec.items.map((item) => [item.id, item.text]));
    return { ok: true, value: { kind: 'match', matches: parsed.value.map((match) => ({ ...match, label: labels.get(match.item) ?? '' })) } };
  }
  if (quote.choiceHint === 'gapselect') {
    const spec = quoteGapSpec(quote.text);
    if (!spec) return fail('invalid_option', 'в вопросе не найдено описание пропусков и вариантов');
    const parsed = parseGapSelect(raw, spec);
    if (!parsed.ok) return parsed;
    const labels = new Map(spec.options.map((option) => [option.id, option.text]));
    return { ok: true, value: { kind: 'gapselect', answers: parsed.value.map((answer) => ({ ...answer, label: labels.get(answer.option) ?? '' })) } };
  }
  if (quote.choiceHint === 'select') {
    const spec = quoteSelectSpec(quote.text);
    if (!spec) return fail('invalid_option', 'в вопросе не найдено описание строк и вариантов');
    const parsed = parseSelectMatch(raw, spec);
    if (!parsed.ok) return parsed;
    const rows = new Map(spec.rows.map((row) => [row.id, row.text]));
    const labels = new Map(spec.options.map((option) => [option.id, option.text]));
    return {
      ok: true,
      value: {
        kind: 'select',
        selections: parsed.value.map((selection) => ({ ...selection, rowText: rows.get(selection.row) ?? '', label: labels.get(selection.option) ?? '' })),
      },
    };
  }
  if (quote.choiceHint === 'unit') {
    const spec = quoteUnitSpec(quote.text);
    if (!spec) return fail('invalid_option', 'в вопросе не найден список единиц');
    const parsed = parseNumberUnit(raw, spec);
    if (!parsed.ok) return parsed;
    const label = spec.units.find(({ id }) => id === parsed.value.unit)?.text ?? '';
    return { ok: true, value: { kind: 'unit', ...parsed.value, label, unitPosition: spec.unitPosition } };
  }
  const parsed = parseChoiceText(raw);
  return parsed.ok ? { ok: true, value: { kind: 'text', text: parsed.value } } : parsed;
}

/** A short explanation for the chat. The raw reply is shown next to it, never replaced by it. */
export function problemText(result: { problem: ReplyProblem; detail?: string; reason?: string }): string {
  const detail = result.detail ? ` (${result.detail})` : '';
  switch (result.problem) {
    case 'refusal':
      return 'Модель отказалась отвечать. Ответ не применён.';
    case 'truncated':
      return 'Провайдер обрезал ответ по лимиту длины. Ответ не применён.';
    case 'empty':
      return 'Модель вернула пустой ответ.';
    case 'no_answer':
      return `Модель сообщила, что данных недостаточно для ответа${result.reason ? `: ${result.reason}` : '.'} ` +
        'Если вопрос опирается на правила или определения курса, добавьте их в настройках в поле «Контекст курса».';
    case 'bad_format':
      return `Ответ модели не в нужном формате${detail}. FloatAI ничего не изменил на странице.`;
    case 'invalid_option':
      return `Модель указала вариант, которого нет в вопросе${detail}. FloatAI ничего не изменил на странице.`;
  }
}

/** The same explanation, short enough for the toolbar icon title. */
export function problemTitle(problem: ReplyProblem): string {
  switch (problem) {
    case 'refusal':
      return 'Модель отказалась отвечать';
    case 'truncated':
      return 'Ответ обрезан провайдером';
    case 'empty':
      return 'Модель вернула пустой ответ';
    case 'no_answer':
      return 'Модели не хватило данных';
    case 'bad_format':
      return 'Ответ модели не в нужном формате';
    case 'invalid_option':
      return 'Модель указала несуществующий вариант';
  }
}
