import { domProbe, extractVisibleText, normalizeExtracted } from './extract';

type TextField = HTMLInputElement | HTMLTextAreaElement;

const PRIVATE_FIELD = /password|passcode|pin.?code|otp|token|secret|verification|one.?time|card.?number/i;
const SCOPE = 'fieldset, [role="group"], section, article, form, main';
const HIDDEN = '[hidden], [inert], [aria-hidden="true"]';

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

export function isEmptyTextField(node: EventTarget | null): node is TextField {
  if (!(node instanceof HTMLTextAreaElement) && !(node instanceof HTMLInputElement && node.type === 'text')) return false;
  if (node.getRootNode() !== document || node.value !== '' || node.matches(':disabled, [readonly]')) return false;
  if (!isVisible(node)) return false;
  const autocomplete = node.getAttribute('autocomplete')?.trim().toLowerCase() || node.form?.getAttribute('autocomplete');
  if (autocomplete && !/^(on|off)$/i.test(autocomplete)) return false;
  return !PRIVATE_FIELD.test([node.id, node.name, node.placeholder, node.getAttribute('aria-label')].join(' '));
}

function plainText(scope: Element, host: HTMLElement): string {
  const range = document.createRange();
  range.selectNodeContents(scope);
  const { text } = extractVisibleText(range, (el) =>
    el === host || el.matches(`input, textarea, select, button, ${HIDDEN}`) ||
    (el instanceof HTMLElement && el.isContentEditable),
  );
  return normalizeExtracted(text);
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

export function readFieldContext(field: TextField, host: HTMLElement, limit: number): {
  text: string; truncated: boolean; groups: ChoiceGroup[]; optionsTooLong?: true;
} {
  let scope = field.closest(SCOPE) ?? field.parentElement;
  if (!scope || scope === document.body) return { text: '', truncated: false, groups: [] };
  let groups = readChoiceGroups(scope, host);
  // Radio questions and the text box can be in sibling fieldsets under the same task.
  for (let outer = scope.parentElement?.closest(SCOPE); !groups.length && outer; outer = outer.parentElement?.closest(SCOPE)) {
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
  if (remaining < 1) return { text: '', truncated: false, groups: [], optionsTooLong: true };
  const hint = normalizeExtracted(field.getAttribute('aria-label') || field.placeholder);
  const visible = plainText(scope, host);
  const chars = Array.from(hint ? `${hint}\n${visible}`.trim() : visible);
  return { text: chars.slice(0, remaining).join('') + suffix, truncated: chars.length > remaining, groups };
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

export function writeFieldReply(field: TextField, draft: string, groups: ChoiceGroup[], host: HTMLElement): boolean {
  if (!isEmptyTextField(field)) return false;
  const reply = groups.length ? parseMixedReply(draft) : { text: draft, choices: [] };
  if (!reply || reply.choices.length !== groups.length || !choicesUnchanged(groups, host)) return false;
  const radios = groups.map(({ options }, index) => options[(reply.choices[index] ?? 0) - 1]?.input);
  if (radios.some((radio) => !radio)) return false;
  const multiline = field instanceof HTMLTextAreaElement;
  const value = multiline ? reply.text.trim() : reply.text.replace(/\s+/g, ' ').trim();
  if (!value || (field.maxLength >= 0 && value.length > field.maxLength)) return false;
  const prototype = multiline ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setValue = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  const setChecked = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set;
  if (!setValue || !setChecked) return false;
  setValue.call(field, value);
  for (const radio of radios) setChecked.call(radio, true);
  field.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: value }));
  for (const radio of radios) {
    if (!radio?.isConnected || !radio.checked) continue;
    radio.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    radio.dispatchEvent(new Event('change', { bubbles: true }));
  }
  return field.value === value && radios.every((radio) => radio?.isConnected && radio.checked);
}
