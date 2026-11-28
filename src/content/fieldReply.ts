import { validEssayText, visibleWordLimits } from '../shared/essayReply';
import { QUESTION_CHOICES_HEADER, questionChoiceLine } from '../shared/answerReply';
import { imageMarker } from '../shared/selectionImage';
import type { FieldAnswerKind } from '../shared/types';
import { domProbe, extractSelectedContent, extractVisibleText, normalizeExtracted, type SelectedImage } from './extract';
import { BEHAVIOUR_CONTROLS, moodleQuestionType, readOnlyQuestion, typeRefusal } from './moodleTypes';
import { UNIT_CONTROLS } from './numberUnit';
import { matchRowText } from './selectMatch';
import { sameSelectedImages } from './selectionImages';
import { ownerOf, writable, type Owner } from './writeGuard';

export type TextField = HTMLInputElement | HTMLTextAreaElement;

const PRIVATE_FIELD = /password|passcode|pin.?code|otp|token|secret|verification|one.?time|card.?number/i;
const SCOPE = 'fieldset, [role="group"], section, article, form, main';
const HIDDEN = '[hidden], [inert], [aria-hidden="true"]';
// Moodle: .que holds one question, .qtext is its text. The rest of .que is status, grade, flag, buttons and feedback.
const QUESTION = '.que';
const CONDITION = '.qtext';
const QUESTION_CHROME = '.info, .im-controls, .outcome, .feedback, .history, .validationerror, .questionflag';
// Moodle keeps a hidden, checked "Clear my choice" radio in each single-answer group.
const CLEAR_CHOICE = '.qtype_multichoice_clearchoice';

type Choice = { input: HTMLInputElement; label: string };
export type ChoiceGroup = { name: string; form: HTMLFormElement | null; question: string; options: Choice[] };

type SelectedRadio = {
  input: HTMLInputElement;
  labels: Element[];
  name: string;
  form: HTMLFormElement | null;
  checked: HTMLInputElement | undefined;
};

function isVisible(element: HTMLElement): boolean {
  return element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility === 'visible' && !element.closest(HIDDEN);
}

/** Text boxes FloatAI can fill: textarea, input without a type, type="text" and type="number". */
function isTextLike(node: EventTarget | null): node is TextField {
  return node instanceof HTMLTextAreaElement ||
    (node instanceof HTMLInputElement && (node.type === 'text' || node.type === 'number'));
}

export function isEmptyTextField(node: EventTarget | null): node is TextField {
  if (!isTextLike(node)) return false;
  if (node.getRootNode() !== document || node.value !== '' || node.matches(':disabled, [readonly]')) return false;
  // A number box reports an empty value while it holds unfinished input such as "-".
  if (node instanceof HTMLInputElement && node.validity.badInput) return false;
  if (!isVisible(node)) return false;
  const autocomplete = node.getAttribute('autocomplete')?.trim().toLowerCase() || node.form?.getAttribute('autocomplete');
  if (autocomplete && !/^(on|off)$/i.test(autocomplete)) return false;
  return !PRIVATE_FIELD.test([node.id, node.name, node.placeholder, node.getAttribute('aria-label')].join(' '));
}

const skipControls = (el: Element, host: HTMLElement): boolean =>
  el === host || el.matches(`input, textarea, select, button, ${HIDDEN}`) ||
  (el instanceof HTMLElement && el.isContentEditable);

function plainText(scope: Element, host: HTMLElement): string {
  const range = document.createRange();
  range.selectNodeContents(scope);
  const { text } = extractVisibleText(range, (el) => skipControls(el, host));
  return normalizeExtracted(text);
}

export type QuestionCondition = { text: string; images: SelectedImage[]; hiddenExcluded: boolean };

/** Visible text and images of one Moodle question, without its status, buttons, fields and typed answers. */
export function readQuestionCondition(question: Element, host: HTMLElement): QuestionCondition {
  const range = document.createRange();
  range.selectNodeContents(question.querySelector(CONDITION) ?? question);
  const { text, images, hiddenExcluded } = extractSelectedContent(range, (el) => skipControls(el, host) || el.matches(QUESTION_CHROME));
  return { text: normalizeExtracted(text), images, hiddenExcluded };
}

export function sameQuestionCondition(a: QuestionCondition, b: QuestionCondition): boolean {
  return a.text === b.text && sameSelectedImages(a.images, b.images);
}

export function fieldAnswerKind(field: TextField, question: Element | null): FieldAnswerKind | undefined {
  if (field instanceof HTMLInputElement && field.type === 'number') return 'number';
  return question ? 'text' : undefined;
}

/** The part of `range` inside `scope`. */
function clipRange(range: Range, scope: Element): Range {
  const part = document.createRange();
  part.selectNodeContents(scope);
  if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0) part.setStart(range.startContainer, range.startOffset);
  if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0) part.setEnd(range.endContainer, range.endOffset);
  return part;
}

const compactText = (range: Range): string => range.toString().replace(/\s+/g, '');

function selectsPartOf(range: Range, question: Element): boolean {
  if (!range.intersectsNode(question)) return false;
  // A triple click can end at the very start of the next question. That edge alone does not count.
  const part = clipRange(range, question);
  return !!compactText(part) || Array.from(question.querySelectorAll('img')).some((image) => part.intersectsNode(image));
}

function questionFields(question: Element): TextField[] {
  const probe = domProbe();
  return Array.from(question.querySelectorAll('input, textarea')).filter((el): el is TextField =>
    isTextLike(el) && !el.closest(BEHAVIOUR_CONTROLS) && isVisible(el) && !probe.isHiddenSubtree(el),
  );
}

/** Labels of a radio: <label for>, a wrapping <label>, and elements named by aria-labelledby. */
function radioLabels(input: HTMLInputElement, scope: ParentNode = document): Element[] {
  const labels: Element[] = Array.from(input.labels ?? []);
  for (const id of (input.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean)) {
    const label = document.getElementById(id);
    if (label && !labels.includes(label) && (scope === document || scope.contains(label))) labels.push(label);
  }
  return labels;
}

/**
 * A radio the user can pick: enabled, not hidden, and visible itself or through its label. Behaviour controls such as
 * the certainty choice of certainty-based marking are the student's own and never an answer option.
 */
function availableRadio(input: HTMLInputElement, question: Element): boolean {
  if (input.matches(':disabled') || input.closest(`${HIDDEN}, ${CLEAR_CHOICE}, ${BEHAVIOUR_CONTROLS}`)) return false;
  if (isVisible(input) && !domProbe().isHiddenSubtree(input)) return true;
  return radioLabels(input, question).some((label) => label instanceof HTMLElement && isVisible(label));
}

/** Single-answer groups of a question, each with at least two options the user can pick. */
function questionRadioGroups(question: Element): HTMLInputElement[][] {
  const groups = new Map<string, HTMLInputElement[]>();
  for (const input of question.querySelectorAll<HTMLInputElement>('input[type="radio"]')) {
    if (!availableRadio(input, question)) continue;
    const key = input.name || `unnamed-${groups.size}`;
    groups.set(key, [...(groups.get(key) ?? []), input]);
  }
  return [...groups.values()].filter((group) => group.length > 1);
}

function questionCheckboxes(question: Element): HTMLInputElement[] {
  return Array.from(question.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
    .filter((input) => input.closest('.answer') && availableRadio(input, question));
}

export type SelectedQuestion =
  | { kind: 'none' }
  | { kind: 'question'; question: Element }
  | { kind: 'error'; message: string };

/** The Moodle question under the selection. `none` means the selection is outside any question. */
export function selectedQuestion(range: Range): SelectedQuestion {
  const touched = Array.from(document.querySelectorAll(QUESTION)).filter((question) => selectsPartOf(range, question));
  const [question] = touched;
  if (!question) return { kind: 'none' };
  if (touched.length > 1) return { kind: 'error', message: 'Выделение захватывает несколько вопросов. Выделите один вопрос' };
  if (compactText(range) !== compactText(clipRange(range, question))) {
    return { kind: 'error', message: 'Выделение выходит за пределы вопроса. Выделите только текст вопроса' };
  }
  return { kind: 'question', question };
}

/**
 * The Moodle question whose text was clicked: its condition, or the text of a row in a matching question. `none` means
 * the click is outside these texts. FloatAI sends the only `.qtext` of a question, so several texts or a nested question
 * make the target unclear.
 */
export function clickedQuestion(target: Element): SelectedQuestion {
  const cloze = target.closest('.que.multianswer');
  if (cloze && target.closest('.formulation') && !target.closest(`${QUESTION_CHROME}, input,select,textarea,button,label,.accesshide,.sr-only,.answer,.subquestion`)) {
    if (cloze.querySelectorAll('.formulation').length !== 1 || cloze.querySelector('.que') || cloze.parentElement?.closest('.que')) {
      return { kind: 'error', message: 'Не удалось определить структуру Cloze' };
    }
    return { kind: 'question', question: cloze };
  }
  const condition = target.closest(CONDITION) ?? matchRowText(target);
  const question = condition?.closest(QUESTION);
  if (!condition || !question) return { kind: 'none' };
  const nested = target.closest(QUESTION) !== question || !!question.querySelector(QUESTION) || !!question.parentElement?.closest(QUESTION);
  if (nested || question.querySelectorAll(CONDITION).length !== 1) {
    return { kind: 'error', message: 'Не удалось определить условие вопроса: структура неоднозначна. Выберите ответ вручную' };
  }
  return { kind: 'question', question };
}

export type QuestionTarget =
  /** A known type whose controls FloatAI cannot fill, such as an essay in a rich text editor. */
  | { kind: 'unsupported' }
  | { kind: 'field'; field: TextField }
  | { kind: 'choice' }
  | { kind: 'match' }
  | { kind: 'select' }
  /** A number box with a separate unit control: see numberUnit.ts. */
  | { kind: 'unit' }
  /** Blanks with drop-down lists in the passage of a "Select missing words" question: see gapSelect.ts. */
  | { kind: 'gapselect' }
  | { kind: 'essay' }
  | { kind: 'cloze' }
  | { kind: 'ordering' }
  | { kind: 'imageDrop' }
  | { kind: 'markers' }
  | { kind: 'error'; message: string };

/**
 * What FloatAI answers in one Moodle question. The type comes first (see moodleTypes.ts): unknown types, types FloatAI
 * does not fill yet and descriptions are named, and nothing is sent. Then: the places of a "Drag and drop into text"
 * question, the drop-down lists of a matching question, the number box and unit control of a numerical or calculated
 * question, or, for the simple types, the only empty text box, the one unanswered radio group, or the checkboxes. The
 * controls must fit the type, so a question that looks unusual for its type is not filled by a looser rule.
 * `unsupported` means a known type without controls FloatAI fills.
 */
export function questionTarget(question: Element): QuestionTarget {
  const type = moodleQuestionType(question);
  const refusal = typeRefusal(type);
  if (refusal) return { kind: 'error', message: refusal };
  if (readOnlyQuestion(question)) return { kind: 'error', message: 'Вопрос открыт только для просмотра' };
  if (type.route === 'ddwtos') return { kind: 'match' };
  if (type.route === 'select') return { kind: 'select' };
  if (type.route === 'gapselect') return { kind: 'gapselect' };
  if (type.route === 'essay') return { kind: 'essay' };
  if (type.route === 'cloze') return { kind: 'cloze' };
  if (type.route === 'ordering') return { kind: 'ordering' };
  if (type.route === 'imageDrop') return { kind: 'imageDrop' };
  if (type.route === 'markers') return { kind: 'markers' };
  // A numerical or calculated question with a separate unit never falls back to the box alone.
  if (type.route === 'number' && question.querySelector(UNIT_CONTROLS)) return { kind: 'unit' };
  if (type.route !== 'generic' && type.route !== 'number') return { kind: 'unsupported' };
  if (question.querySelector(UNIT_CONTROLS)) {
    return { kind: 'error', message: 'В вопросе есть выбор единиц измерения, которого у вопросов этого типа не бывает. Ответьте вручную' };
  }
  const lists = Array.from(question.querySelectorAll('select')).filter((list) => !list.closest(BEHAVIOUR_CONTROLS) && isVisible(list));
  if (lists.length) return { kind: 'error', message: 'В вопросе есть выпадающий список, который FloatAI здесь не заполняет. Ответьте вручную' };
  const target = genericTarget(question);
  const expected = type.route === 'number' || type.controls === 'field' ? 'field' : 'choice';
  if ((target.kind === 'field' || target.kind === 'choice') && target.kind !== expected) {
    return { kind: 'error', message: 'Вопрос устроен не так, как обычно для его типа. Ответьте вручную' };
  }
  return target;
}

/** The only empty text box, the one unanswered radio group, or the checkboxes of a simple question. */
function genericTarget(question: Element): QuestionTarget {
  const fields = questionFields(question);
  const [field] = fields;
  if (!field) {
    const groups = questionRadioGroups(question);
    const checkboxes = questionCheckboxes(question);
    if (checkboxes.length && groups.length) return { kind: 'error', message: 'В вопросе несколько типов вариантов' };
    if (checkboxes.length) {
      if (checkboxes.some((input) => input.checked)) return { kind: 'error', message: 'Вариант уже выбран. Измените ответ вручную' };
      return { kind: 'choice' };
    }
    if (groups.length > 1) return { kind: 'error', message: 'В вопросе несколько групп вариантов. Выберите ответ вручную' };
    if (!groups[0]) return { kind: 'unsupported' };
    if (groups[0].some((input) => input.checked)) return { kind: 'error', message: 'Вариант уже выбран. Измените ответ вручную' };
    return { kind: 'choice' };
  }
  if (fields.length > 1) {
    return { kind: 'error', message: 'В вопросе несколько полей ответа. Выберите поле через «Ответить в поле»' };
  }
  const filled = field.value !== '' || (field instanceof HTMLInputElement && field.validity.badInput);
  if (isEmptyTextField(field)) return { kind: 'field', field };
  return { kind: 'error', message: filled ? 'Поле ответа уже заполнено' : 'Поле ответа недоступно для вставки' };
}

export type QuestionOption = { input: HTMLInputElement; label: string; images: SelectedImage[] };

export interface QuestionChoice {
  question: Element;
  condition: QuestionCondition;
  options: QuestionOption[];
  /** Condition and numbered options, as sent to the provider. */
  text: string;
  /** Condition images, then option images, in marker order. */
  images: SelectedImage[];
  /** An option the user has already picked. */
  checked: HTMLInputElement | undefined;
  multiple: boolean;
}

/** The text, options and option images of a single-answer Moodle question. Each image stays with its radio. */
export function readQuestionChoice(question: Element, host: HTMLElement): QuestionChoice | { error: string } {
  const groups = questionRadioGroups(question);
  const checkboxes = questionCheckboxes(question);
  const multiple = checkboxes.length > 0;
  if (multiple && groups.length) return { error: 'Вопрос изменился' };
  const group = multiple ? checkboxes : groups[0];
  if (!group || groups.length > 1) return { error: 'Вопрос изменился' };
  const condition = readQuestionCondition(question, host);
  const images = [...condition.images];
  const options: QuestionOption[] = [];
  for (const input of group) {
    const parts: string[] = [];
    const own: SelectedImage[] = [];
    for (const label of radioLabels(input, question)) {
      const range = document.createRange();
      range.selectNodeContents(label);
      const part = extractSelectedContent(range, (el) => skipControls(el, host), images.length + 1);
      images.push(...part.images);
      own.push(...part.images);
      parts.push(part.text);
    }
    const label = normalizeExtracted(parts.join(' ')).replace(/\s+/g, ' ') || input.getAttribute('aria-label')?.trim() || '';
    if (!label) return { error: 'У варианта нет подписи. Выберите ответ вручную' };
    options.push({ input, label, images: own });
  }
  const lines = options.map(({ label }, index) => questionChoiceLine(index + 1, label)).join('\n');
  const text = `${condition.text}\n\n${QUESTION_CHOICES_HEADER}\n${lines}`;
  return { question, condition, options, text, images, checked: group.find((input) => input.checked), multiple };
}

export function sameQuestionChoice(saved: QuestionChoice, current: QuestionChoice): boolean {
  return saved.question === current.question && saved.multiple === current.multiple && saved.text === current.text && sameSelectedImages(saved.images, current.images) &&
    saved.options.length === current.options.length &&
    saved.options.every(({ input }, index) => input === current.options[index]?.input);
}

/** The option the model chose: a number, or the marker of an image inside one option's label. */
export function chosenOption(choice: QuestionChoice, answer: number | string | null): QuestionOption | null {
  if (typeof answer === 'number') return choice.options[answer - 1] ?? null;
  const image = choice.images.find((_, index) => answer === imageMarker(index + 1))?.element;
  const matches = image ? choice.options.filter(({ images }) => images.some(({ element }) => element === image)) : [];
  return matches.length === 1 ? matches[0] ?? null : null;
}

/** The question and form an option belonged to when FloatAI read it. */
export const optionOwner = ({ input }: QuestionOption, question: Element): Owner => ownerOf(input, question);

/** Whether FloatAI may check this option now: see `writable`. A radio Moodle hides counts through its visible label. */
export function optionWritable({ input }: QuestionOption, owner: Owner): boolean {
  return writable(input, owner, radioLabels(input, owner.question));
}

/**
 * Checks the radio or checkbox the way a click does, so the page gets input and change events. Right before the click
 * it checks the option again (attached, in its question and form, enabled including its fieldset, visible, unchecked):
 * a handler of an earlier option may have changed it.
 */
export function checkOption(option: QuestionOption, owner: Owner): boolean {
  const { input } = option;
  if (!optionWritable(option, owner) || input.checked) return false;
  input.click();
  return input.isConnected && input.checked;
}

function groupMembers(name: string, form: HTMLFormElement | null): HTMLInputElement[] {
  return Array.from(document.getElementsByName(name)).filter((el): el is HTMLInputElement =>
    el instanceof HTMLInputElement && el.type === 'radio' && el.form === form,
  );
}

export function readSelectedRadios(range: Range): SelectedRadio[] {
  const radios: SelectedRadio[] = [];
  for (const input of document.querySelectorAll<HTMLInputElement>('input[type="radio"]')) {
    const selectedLabels = radioLabels(input).filter((label) => range.intersectsNode(label));
    if (!selectedLabels.length) continue;
    const { name, form } = input;
    const members = name ? groupMembers(name, form) : [input];
    radios.push({ input, labels: selectedLabels, name, form, checked: members.find((member) => member.checked) });
  }
  return radios;
}

export function selectMatchedRadio(radios: SelectedRadio[], match: Range, image?: HTMLImageElement): 'selected' | 'unlinked' | 'unavailable' {
  const matchesLabel = ({ labels }: SelectedRadio): boolean => labels.some((label) =>
    image ? label.contains(image) : label.contains(match.startContainer) && label.contains(match.endContainer),
  );
  const saved = radios.filter(matchesLabel);
  const current = readSelectedRadios(match).filter(matchesLabel);
  if (!saved.length && !current.length) return 'unlinked';
  const option = saved[0];
  const latest = current[0];
  if (!option || !latest || saved.length !== 1 || current.length !== 1 || option.input !== latest.input ||
    option.name !== latest.name || option.form !== latest.form || option.checked !== latest.checked) return 'unavailable';
  const { input } = latest;
  if (input.matches(':disabled') || !isVisible(input) || domProbe().isHiddenSubtree(input)) return 'unavailable';
  if (!input.checked) input.click();
  return input.isConnected && input.checked ? 'selected' : 'unavailable';
}

function readChoice(input: HTMLInputElement, host: HTMLElement): string {
  if (!isVisible(input) || domProbe().isHiddenSubtree(input) || input.matches(':disabled')) return '';
  return (radioLabels(input).map((label) => plainText(label, host)).filter(Boolean).join(' ') ||
    input.getAttribute('aria-label')?.trim() || '').replace(/\s+/g, ' ');
}

function readQuestion(members: HTMLInputElement[], host: HTMLElement): string {
  const fieldset = members[0]?.closest('fieldset');
  if (!fieldset || members.some((member) => member.closest('fieldset') !== fieldset)) return '';
  const legend = fieldset.querySelector(':scope > legend');
  return legend ? plainText(legend, host).replace(/\s+/g, ' ') : '';
}

function readChoiceGroups(scope: Element, host: HTMLElement): ChoiceGroup[] {
  const groups: ChoiceGroup[] = [];
  const seen = new Set<HTMLInputElement>();
  for (const input of scope.querySelectorAll<HTMLInputElement>('input[type="radio"][name]')) {
    if (!input.name || seen.has(input) || input.closest(BEHAVIOUR_CONTROLS)) continue;
    const members = groupMembers(input.name, input.form);
    members.forEach((member) => seen.add(member));
    if (members.length < 2 || members.length > 12 || members.some((member) => !scope.contains(member) || member.checked)) continue;
    const options = members.map((member) => ({ input: member, label: readChoice(member, host) }));
    if (options.every(({ label }) => label.length > 0) && new Set(options.map(({ label }) => label)).size === options.length) {
      groups.push({ name: input.name, form: input.form, question: readQuestion(members, host), options });
    }
  }
  return groups;
}

export interface FieldContext {
  text: string;
  truncated: boolean;
  groups: ChoiceGroup[];
  /** The Moodle question that owns the field. Only its text and images are sent. */
  question: Element | null;
  condition: QuestionCondition | null;
  optionsTooLong?: true;
}

export function readFieldContext(field: TextField, host: HTMLElement, limit: number): FieldContext {
  const question = field.closest(QUESTION);
  let scope = question ?? field.closest(SCOPE) ?? field.parentElement;
  const empty = { text: '', truncated: false, groups: [], question, condition: null };
  if (!scope || scope === document.body) return empty;
  let groups = readChoiceGroups(scope, host);
  // Radio questions and the text box can be in sibling fieldsets under the same task. A Moodle question stays alone.
  for (let outer = question ? null : scope.parentElement?.closest(SCOPE); !groups.length && outer; outer = outer.parentElement?.closest(SCOPE)) {
    if (outer.querySelectorAll('textarea, input[type="text"], input:not([type])').length !== 1) break;
    const nearby = readChoiceGroups(outer, host);
    if (nearby.length) {
      scope = outer;
      groups = nearby;
    }
  }
  const options = groups.map(({ options, question }, index) => {
    const labels = options.map(({ label }, option) => `${option + 1}. ${label}`).join('\n');
    return `Группа ${index + 1}:${question ? ` ${question}` : ''}\n${labels}`;
  }).join('\n\n');
  const suffix = options ? `\n\nВарианты по группам:\n${options}` : '';
  const remaining = limit - Array.from(suffix).length;
  if (remaining < 1) return { ...empty, optionsTooLong: true };
  const hint = normalizeExtracted(field.getAttribute('aria-label') || field.placeholder);
  const condition = question ? readQuestionCondition(question, host) : null;
  const visible = condition?.text ?? plainText(scope, host);
  const chars = Array.from(hint ? `${hint}\n${visible}`.trim() : visible);
  return { text: chars.slice(0, remaining).join('') + suffix, truncated: chars.length > remaining, groups, question, condition };
}

export function choicesUnchanged(groups: ChoiceGroup[], host: HTMLElement): boolean {
  return groups.every(({ name, form, options, question }) => {
    const members = groupMembers(name, form);
    return members.length === options.length && question === readQuestion(members, host) && options.every(({ input, label }, index) =>
      members[index] === input && !input.checked && label === readChoice(input, host),
    );
  });
}

// The HTML "valid floating-point number" format that input[type=number] accepts.
const NUMBER = /^-?(?:\d+|\d*\.\d+)(?:[eE][-+]?\d+)?$/;

function fieldValue(field: TextField, text: string): string | null {
  if (field instanceof HTMLTextAreaElement) return text.trim() || null;
  const value = text.replace(/\s+/g, ' ').trim();
  if (field.type !== 'number') return value || null;
  const number = value.replace(/^−/, '-').replace(/^(-?\d+),(\d+)$/, '$1.$2');
  return NUMBER.test(number) ? number : null;
}

/** `done` of `total` writes happened before FloatAI stopped: the box counts as one, and each radio group as one. */
export type FieldWriteResult = { ok: true } | { ok: false; done: number; total: number };

/**
 * Writes a reply that was already read and checked (see readQuestionReply): the text for the box and, next to it, one
 * option per radio group. The whole plan is checked before the first write: the box is still empty, every group is as
 * FloatAI read it, and every control is writable. Then each write gets its events at once, and the next control is
 * checked again right before its own write, because a handler of the box or of an earlier group may change it.
 * FloatAI stops there and never undoes what it wrote.
 */
export function writeFieldReply(
  field: TextField, reply: { text: string; choices: readonly number[] }, groups: ChoiceGroup[], host: HTMLElement,
): FieldWriteResult {
  const total = 1 + groups.length;
  const none: FieldWriteResult = { ok: false, done: 0, total };
  if (!isEmptyTextField(field)) return none;
  if (reply.choices.length !== groups.length || !choicesUnchanged(groups, host)) return none;
  const radios = groups.map(({ options }, index) => options[(reply.choices[index] ?? 0) - 1]?.input);
  if (radios.some((radio) => !radio)) return none;
  const multiline = field instanceof HTMLTextAreaElement;
  const value = fieldValue(field, reply.text);
  const essay = field.closest('.que.essay');
  if (essay && !validEssayText(value ?? '', visibleWordLimits(readQuestionCondition(essay, host).text))) return none;
  if (!value || (field.maxLength >= 0 && value.length > field.maxLength)) return none;
  const prototype = multiline ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setValue = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  const setChecked = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set;
  if (!setValue || !setChecked) return none;
  const container = field.closest(QUESTION) ?? document.documentElement;
  const fieldOwner = ownerOf(field, container);
  const steps = radios.map((radio, index) => ({ radio: radio!, group: groups[index]!, owner: ownerOf(radio!, container) }));
  if (!writable(field, fieldOwner) || steps.some(({ radio, owner }) => !writable(radio, owner, radioLabels(radio)))) return none;

  setValue.call(field, value);
  field.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: value }));
  field.dispatchEvent(new Event('change', { bubbles: true }));
  if (!field.isConnected || field.value !== value) return none;
  let done = 1;
  for (const { radio, group, owner } of steps) {
    // Still writable, and no option of its group checked meanwhile by the page or the user.
    if (!writable(radio, owner, radioLabels(radio)) || !choicesUnchanged([group], host)) return { ok: false, done, total };
    setChecked.call(radio, true);
    radio.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    radio.dispatchEvent(new Event('change', { bubbles: true }));
    if (!radio.isConnected || !radio.checked) return { ok: false, done, total };
    done++;
  }
  return field.value === value && radios.every((radio) => radio?.isConnected && radio.checked) ? { ok: true } : { ok: false, done, total };
}
