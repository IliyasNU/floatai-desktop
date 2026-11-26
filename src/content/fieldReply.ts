import type { FieldAnswerKind } from '../shared/types';
import { domProbe, extractSelectedContent, extractVisibleText, normalizeExtracted, type SelectedImage } from './extract';
import { sameSelectedImages } from './selectionImages';

export type TextField = HTMLInputElement | HTMLTextAreaElement;

const PRIVATE_FIELD = /password|passcode|pin.?code|otp|token|secret|verification|one.?time|card.?number/i;
const SCOPE = 'fieldset, [role="group"], section, article, form, main';
const HIDDEN = '[hidden], [inert], [aria-hidden="true"]';
// Moodle: .que holds one question, .qtext is its text. The rest of .que is status, grade, flag, buttons and feedback.
const QUESTION = '.que';
const CONDITION = '.qtext';
const QUESTION_CHROME = '.info, .im-controls, .outcome, .feedback, .history, .validationerror, .questionflag';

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
    isTextLike(el) && isVisible(el) && !probe.isHiddenSubtree(el),
  );
}

export type QuestionPick =
  | { kind: 'none' }
  | { kind: 'choices' }
  | { kind: 'field'; field: TextField }
  | { kind: 'error'; message: string };

/**
 * Finds the Moodle question under the selection. `none` means the selection is outside any question,
 * and `choices` means the question has no text box, so the regular choice hint applies.
 */
export function pickQuestion(range: Range): QuestionPick {
  const touched = Array.from(document.querySelectorAll(QUESTION)).filter((question) => selectsPartOf(range, question));
  const [question] = touched;
  if (!question) return { kind: 'none' };
  if (touched.length > 1) return { kind: 'error', message: 'Выделение захватывает несколько вопросов. Выделите один вопрос' };
  if (compactText(range) !== compactText(clipRange(range, question))) {
    return { kind: 'error', message: 'Выделение выходит за пределы вопроса. Выделите только текст вопроса' };
  }
  const fields = questionFields(question);
  const [field] = fields;
  if (!field) return { kind: 'choices' };
  if (fields.length > 1) {
    return { kind: 'error', message: 'В вопросе несколько полей ответа. Выберите поле через «Ответить в поле»' };
  }
  const filled = field.value !== '' || (field instanceof HTMLInputElement && field.validity.badInput);
  if (isEmptyTextField(field)) return { kind: 'field', field };
  return { kind: 'error', message: filled ? 'Поле ответа уже заполнено' : 'Поле ответа недоступно для вставки' };
}

function groupMembers(name: string, form: HTMLFormElement | null): HTMLInputElement[] {
  return Array.from(document.getElementsByName(name)).filter((el): el is HTMLInputElement =>
    el instanceof HTMLInputElement && el.type === 'radio' && el.form === form,
  );
}

export function readSelectedRadios(range: Range): SelectedRadio[] {
  const radios: SelectedRadio[] = [];
  for (const input of document.querySelectorAll<HTMLInputElement>('input[type="radio"]')) {
    const labels: Element[] = Array.from(input.labels ?? []);
    for (const id of (input.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean)) {
      const label = document.getElementById(id);
      if (label) labels.push(label);
    }
    const selectedLabels = labels.filter((label) => range.intersectsNode(label));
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
  return (Array.from(input.labels ?? []).map((label) => plainText(label, host)).filter(Boolean).join(' ') ||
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
    if (!input.name || seen.has(input)) continue;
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

export function parseMixedReply(raw: string): { text: string; choices: number[] } | null {
  try {
    const json = raw.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1');
    const parsed = JSON.parse(json) as { text?: unknown; choices?: unknown } | null;
    if (typeof parsed?.text !== 'string' || !parsed.text.trim() || !Array.isArray(parsed.choices) ||
      !parsed.choices.every((choice: unknown) => Number.isSafeInteger(choice) && Number(choice) >= 1)) return null;
    return { text: parsed.text, choices: parsed.choices as number[] };
  } catch {
    return null;
  }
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

export function writeFieldReply(field: TextField, draft: string, groups: ChoiceGroup[], host: HTMLElement): boolean {
  if (!isEmptyTextField(field)) return false;
  const reply = groups.length ? parseMixedReply(draft) : { text: draft, choices: [] };
  if (!reply || reply.choices.length !== groups.length || !choicesUnchanged(groups, host)) return false;
  const radios = groups.map(({ options }, index) => options[(reply.choices[index] ?? 0) - 1]?.input);
  if (radios.some((radio) => !radio)) return false;
  const multiline = field instanceof HTMLTextAreaElement;
  const value = fieldValue(field, reply.text);
  if (!value || (field.maxLength >= 0 && value.length > field.maxLength)) return false;
  const prototype = multiline ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setValue = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  const setChecked = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set;
  if (!setValue || !setChecked) return false;
  setValue.call(field, value);
  for (const radio of radios) setChecked.call(radio, true);
  field.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: value }));
  field.dispatchEvent(new Event('change', { bubbles: true }));
  for (const radio of radios) {
    if (!radio?.isConnected || !radio.checked) continue;
    radio.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    radio.dispatchEvent(new Event('change', { bubbles: true }));
  }
  return field.value === value && radios.every((radio) => radio?.isConnected && radio.checked);
}
