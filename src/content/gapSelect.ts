import { GAP_SPEC_HEADER, type GapAnswer, type GapSpec } from '../shared/answerReply';
import { extractSelectedContent, normalizeExtracted, type SelectedImage } from './extract';
import {
  chooseOption, chosenOption, HIDDEN, interrupted, isVisible, QUESTION_CHROME, questionLists, readList, sameElements, type ReadError,
} from './listControls';
import { sameSelectedImages } from './selectionImages';
import { ownerOf, planOption, writable } from './writeGuard';

/**
 * Moodle "Select missing words" questions (`qtype_gapselect`): a passage with a drop-down list in place of each blank.
 *
 * Markup (question/type/gapselect/renderer.php and rendererbase.php, checked on Moodle 4.5):
 * - the passage is `.qtext`; Moodle glues the text fragments and the blanks together, so paragraphs, lists and tables
 *   of the question text stay as the author wrote them;
 * - each blank is `span.control.group{G}` with a hidden label ("Blank N") and `select.custom-select.place{N}` named
 *   `q{usage}:{slot}_p{N}`;
 * - the first option is the empty entry (value "", shown as a non-breaking space). The other options are the choices
 *   of the blank's group in a shuffled order; their values are choice keys, which FloatAI only uses to tell options apart;
 * - there is no JavaScript widget. Moodle saves the values when the attempt form is submitted, for example by "Next page";
 * - Moodle grades a blank by the exact choice, so two options with the same text in one list are different answers.
 *   FloatAI stops there instead of guessing (see `readList`).
 *
 * Blanks are B1, B2, … in passage order. Options get question-wide IDs by their text, so a word that several groups
 * offer keeps one ID, and each blank lists the IDs its own list offers.
 */
const QUESTION = '.que';
const CONDITION = '.qtext';
const BLANK = 'span.control';
const MAX_BLANKS = 60;

export interface GapBlank {
  /** B1, B2, … in passage order. */
  id: string;
  /** The `span.control` that holds the list. It stands for the blank in the passage. */
  control: Element;
  select: HTMLSelectElement;
  placeholder: HTMLOptionElement;
  options: { id: string; option: HTMLOptionElement }[];
  all: HTMLOptionElement[];
  value: string;
  filled?: string;
}

export interface GapSelectQuestion {
  question: Element;
  blanks: GapBlank[];
  options: { id: string; text: string }[];
  /** The passage with [B1]-style labels, then the JSON description of blanks and options, as sent to the provider. */
  text: string;
  images: SelectedImage[];
  hiddenExcluded: boolean;
}

const blankLabel = (id: string): string => `[${id}]`;

const skip = (host: HTMLElement) => (el: Element): boolean =>
  el === host || el.matches(`input, textarea, select, button, ${HIDDEN}, ${QUESTION_CHROME}`) ||
  (el instanceof HTMLElement && el.isContentEditable);

/** The blanks, lists and current answers of the question, without the "everything is filled" check. */
function readBlanks(question: Element, host: HTMLElement): Omit<GapSelectQuestion, 'text'> & { passage: string } | ReadError {
  const conditions = question.querySelectorAll(CONDITION);
  const passage = conditions[0];
  if (conditions.length !== 1 || !passage || question.querySelector(QUESTION) || question.parentElement?.closest(QUESTION)) {
    return { error: 'Не удалось определить условие вопроса: структура неоднозначна. Ответьте вручную' };
  }
  const lists = questionLists(question);
  if (!lists.length) return { error: 'В вопросе нет пропусков со списками. Ответьте вручную' };
  if (lists.some((select) => !passage.contains(select))) return { error: 'В вопросе есть списки вне текста с пропусками. Ответьте вручную' };
  if (lists.length > MAX_BLANKS) return { error: 'В вопросе слишком много пропусков. Ответьте вручную' };
  if (lists.every((select) => select.disabled)) return { error: 'Вопрос открыт только для просмотра' };
  if (lists.some((select) => select.disabled || select.multiple)) return { error: 'Часть списков недоступна. Ответьте вручную' };
  if (lists.some((select) => !isVisible(select))) return { error: 'Списки скрыты или заменены другим элементом. Ответьте вручную' };

  const ids = new Map<string, { id: string; text: string }>();
  const blanks: GapBlank[] = [];
  for (const [index, select] of lists.entries()) {
    const n = index + 1;
    const control = select.closest(BLANK);
    if (!control || !passage.contains(control) || control.querySelectorAll('select').length !== 1) {
      return { error: 'Не удалось прочитать пропуски вопроса. Ответьте вручную' };
    }
    // The same text keeps its ID in every blank, even when another group offers it or the lists are shuffled.
    const list = readList(select, { of: `пропуска ${n}`, in: `пропуске ${n}` }, (_, label) => {
      let entry = ids.get(label);
      if (!entry) {
        entry = { id: `O${ids.size + 1}`, text: label };
        ids.set(label, entry);
      }
      return entry.id;
    });
    if ('error' in list) return list;
    blanks.push({ id: `B${n}`, control, select, ...list });
  }

  const range = document.createRange();
  range.selectNodeContents(passage);
  const skipped = skip(host);
  const plain = extractSelectedContent(range, skipped, 1, (el) => (el.matches(BLANK) ? '' : null));
  if (/\[B\d+\]/.test(plain.text)) return { error: 'В тексте вопроса уже есть метки вида [B1]. Ответьте вручную' };
  const byControl = new Map(blanks.map((blank) => [blank.control, blank.id]));
  const content = extractSelectedContent(range, skipped, 1, (el) => {
    if (!el.matches(BLANK)) return null;
    const id = byControl.get(el);
    return id ? blankLabel(id) : '';
  }, true);
  const text = normalizeExtracted(content.text);
  if (blanks.some(({ id }) => !text.includes(blankLabel(id)))) return { error: 'Пропуск скрыт или не виден в тексте. Ответьте вручную' };
  return { question, blanks, options: [...ids.values()], images: content.images, hiddenExcluded: content.hiddenExcluded, passage: text };
}

/** One "Select missing words" question, as FloatAI sends it, or why FloatAI cannot fill it. */
export function readGapSelect(question: Element, host: HTMLElement): GapSelectQuestion | ReadError {
  const read = readBlanks(question, host);
  if ('error' in read) return read;
  if (read.blanks.every((blank) => blank.filled)) return { error: 'Все пропуски уже заполнены. Измените ответ вручную' };
  const spec: GapSpec = {
    blanks: read.blanks.map(({ id, options, filled }) => ({ id, options: options.map((option) => option.id), ...(filled ? { filled } : {}) })),
    options: read.options,
  };
  const { passage, ...rest } = read;
  return { ...rest, text: `${passage}\n\n${GAP_SPEC_HEADER}\n${JSON.stringify(spec)}` };
}

function sameBlanks(saved: GapBlank[], current: GapBlank[]): boolean {
  return saved.length === current.length && saved.every((blank, index) => {
    const now = current[index];
    return !!now && now.id === blank.id && now.control === blank.control && now.select === blank.select && now.value === blank.value &&
      now.filled === blank.filled && sameElements(now.all, blank.all) &&
      sameElements(now.options.map(({ option }) => option), blank.options.map(({ option }) => option));
  });
}

/** The passage, its lists, their options and every chosen option are as they were when FloatAI read them. */
export function sameGapSelect(saved: GapSelectQuestion, current: GapSelectQuestion): boolean {
  return saved.question === current.question && saved.text === current.text && sameSelectedImages(saved.images, current.images) &&
    sameBlanks(saved.blanks, current.blanks);
}

export type GapApplyResult = { ok: true } | { ok: false; message: string };

/**
 * Picks one option in each empty blank. The question, every blank and every option are checked against the page before
 * the first change; blanks the user already filled stay as they are. Each list gets `input` and `change` events. FloatAI
 * stops as soon as the page changes or replaces a list, reports how many blanks it filled, and never undoes them, so it
 * cannot overwrite a later choice of the user. Success is reported only after every list is read back.
 */
export function applyGapSelect(saved: GapSelectQuestion, answers: GapAnswer[], host: HTMLElement): GapApplyResult {
  const current = saved.question.isConnected ? readGapSelect(saved.question, host) : null;
  if (!current || 'error' in current || !sameGapSelect(saved, current)) return { ok: false, message: 'Вопрос или ответ на странице изменился' };
  const plan = answers.map(({ blank, option }) => {
    const target = current.blanks.find(({ id }) => id === blank);
    return { blank: target, option: target?.options.find(({ id }) => id === option)?.option };
  });
  const empty = current.blanks.filter((blank) => !blank.filled);
  if (plan.some(({ blank, option }) => !blank || !option || blank.filled) || new Set(plan.map(({ blank }) => blank)).size !== plan.length ||
    empty.some((blank) => !plan.some((step) => step.blank === blank))) {
    return { ok: false, message: 'Ответ не подходит к пропускам вопроса' };
  }

  // The whole plan is checked before the first write, and each list again right before its own write.
  const steps = plan.map(({ blank, option }) => ({ blank: blank!, planned: planOption(option!), owner: ownerOf(blank!.select, saved.question) }));
  if (steps.some(({ blank, owner }) => !writable(blank.select, owner))) return { ok: false, message: 'Список пропуска недоступен для выбора. Ответьте вручную' };
  let done = 0;
  for (const { blank, planned, owner } of steps) {
    if (!chooseOption(blank.select, planned, blank.placeholder, owner) || !saved.question.isConnected) return interrupted(done, plan.length);
    done++;
  }

  // Read the question back: the same lists, with the proposed options in the empty blanks and the user's own elsewhere.
  const after = readBlanks(saved.question, host);
  const expected = new Map(plan.map(({ blank, option }) => [blank!.select, option!]));
  const kept = 'error' in after ? false : after.blanks.length === current.blanks.length && after.blanks.every((blank, index) => {
    const before = current.blanks[index];
    if (!before || blank.select !== before.select || blank.control !== before.control || !sameElements(blank.all, before.all)) return false;
    const option = expected.get(blank.select);
    return option ? chosenOption(blank.select) === option && blank.value === option.value : blank.value === before.value;
  });
  return kept ? { ok: true } : interrupted(done, plan.length);
}
