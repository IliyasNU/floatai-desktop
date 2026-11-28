import { CLOZE_SPEC_HEADER, parseCloze, type ClozeAnswer, type ClozePartSpec, type ClozeSpec } from '../shared/clozeReply';
import { extractSelectedContent, normalizeExtracted, type SelectedImage } from './extract';
import { availableOption, chosenOption, HIDDEN, isVisible, optionLabel, QUESTION_CHROME, sameElements, sameLabel, type ReadError } from './listControls';
import { sameSelectedImages } from './selectionImages';
import { ownerOf, planOption, sameOption, writable } from './writeGuard';

type Control = HTMLInputElement | HTMLSelectElement;
type State = { value: string; checked: boolean };
type Option = { id: string; text: string; node: Control | HTMLOptionElement; value: string };
interface Part {
  spec: ClozePartSpec;
  wrapper: Element;
  controls: Control[];
  states: State[];
  names: string[];
  ids: string[];
  forms: (HTMLFormElement | null)[];
  options: Option[];
  allOptions: HTMLOptionElement[];
}
export interface ClozeQuestion {
  question: Element;
  parts: Part[];
  spec: ClozeSpec;
  passage: string;
  text: string;
  images: SelectedImage[];
  hiddenExcluded: boolean;
}
const state = (c: Control): State => ({ value: c.value, checked: c instanceof HTMLInputElement && ['radio', 'checkbox'].includes(c.type) && c.checked });
const message = (error: string): ReadError => ({ error });
const unsupported = (): ReadError => message('Не удалось прочитать все части Cloze. Ответьте вручную');

/** Core Moodle 4.5 Cloze has no .qtext. Its public names identify parts, never grading subtypes. */
function read(question: Element, host: HTMLElement): ClozeQuestion | ReadError {
  if (!question.matches('.que.multianswer') || question.querySelector('.que') || question.parentElement?.closest('.que') ||
    document.body.id === 'page-mod-quiz-review') return unsupported();
  const formulations = question.querySelectorAll('.formulation');
  const body = formulations[0];
  if (formulations.length !== 1 || !body) return unsupported();
  const controls = Array.from(question.querySelectorAll('input:not([type="hidden"]),select,textarea,button,[contenteditable="true"],[role="combobox"]'))
    .filter((c) => !c.closest(QUESTION_CHROME));
  const groups = new Map<string, Control[]>();
  let prefix: string | undefined;
  for (const c of controls) {
    if (!(c instanceof HTMLInputElement || c instanceof HTMLSelectElement) || !body.contains(c) || !isVisible(c) ||
      c.matches(':disabled') || (c instanceof HTMLInputElement && c.readOnly)) return unsupported();
    const name = /^(q[^:]+:\d+_)sub([1-9]\d*)_(answer|choice\d+)$/.exec(c.name);
    if (!name || (prefix && prefix !== name[1])) return unsupported();
    prefix = name[1];
    const key = name[2]!;
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  if (!groups.size || groups.size > 60) return unsupported();
  if (new Set(controls.map((c) => c.id)).size !== controls.length || controls.some((c) => !c.id || document.getElementById(c.id) !== c)) return unsupported();
  const parts: Part[] = [];
  let optionCount = 0;
  for (const members of groups.values()) {
    const first = members[0]!;
    const kind: ClozePartSpec['kind'] = first instanceof HTMLSelectElement || first.type === 'radio' ? 'single'
      : first.type === 'checkbox' ? 'multiple' : 'text';
    const wrapper = first.closest(kind === 'text' || first instanceof HTMLSelectElement ? 'span.subquestion' : '.answer');
    if (!wrapper || !body.contains(wrapper) || members.some((c) => !wrapper.contains(c))) return unsupported();
    const inside = Array.from(wrapper.querySelectorAll('input:not([type="hidden"]),select,textarea'));
    if (!sameElements(inside, members)) return unsupported();
    const options: Option[] = [];
    let allOptions: HTMLOptionElement[] = [];
    if (kind === 'text') {
      if (members.length !== 1 || first.type !== 'text' || !(first instanceof HTMLInputElement) || !/_answer$/.test(first.name)) return unsupported();
    } else if (first instanceof HTMLSelectElement) {
      allOptions = Array.from(first.options);
      if (members.length !== 1 || first.multiple || !/_answer$/.test(first.name) || allOptions[0]?.value !== '' ||
        optionLabel(allOptions[0]) || new Set(allOptions.map((o) => o.value)).size !== allOptions.length ||
        allOptions.slice(1).some((o) => !o.value || !availableOption(o))) return unsupported();
      for (const node of allOptions.slice(1)) options.push({ id: `O${++optionCount}`, text: optionLabel(node), node, value: node.value });
      if (!chosenOption(first)) return unsupported();
    } else {
      if (!members.length || members.some((c) => !(c instanceof HTMLInputElement) || c.type !== first.type) ||
        (kind === 'single' && (wrapper.tagName !== 'FIELDSET' || new Set(members.map((c) => c.name)).size !== 1 || !/_answer$/.test(first.name))) ||
        (kind === 'multiple' && (members.some((c) => !/_choice\d+$/.test(c.name) || c.value !== '1') || new Set(members.map((c) => c.name)).size !== members.length))) return unsupported();
      if (kind === 'single' && new Set(members.map((c) => c.value)).size !== members.length) return unsupported();
      for (const node of members) {
        if (node.labels?.length !== 1) return unsupported();
        options.push({ id: `O${++optionCount}`, text: normalizeExtracted(node.labels[0]!.textContent ?? '').replace(/\s+/g, ' '), node, value: node.value });
      }
    }
    if (kind !== 'text' && (!options.length || options.length > 100 || options.some((o, i) => !o.text || options.slice(0, i).some((p) => sameLabel(p.text, o.text))))) return unsupported();
    const filled = kind === 'text' ? first.value !== '' : first instanceof HTMLSelectElement ? first.selectedIndex !== 0
      : members.some((c) => c instanceof HTMLInputElement && c.checked);
    const spec: ClozePartSpec = { id: `P${parts.length + 1}`, kind, ...(kind !== 'text' ? { options: options.map(({ id, text }) => ({ id, text })) } : {}), ...(filled ? { filled: true } : {}) };
    parts.push({ spec, wrapper, controls: members, states: members.map(state), names: members.map((c) => c.name),
      ids: members.map((c) => c.id), forms: members.map((c) => c.form), options, allOptions });
  }
  if (new Set(parts.map((p) => p.wrapper)).size !== parts.length) return unsupported();
  const byWrapper = new Map(parts.map((p) => [p.wrapper, `[${p.spec.id}]`]));
  const skip = (e: Element): boolean => e === host || e.matches(`${QUESTION_CHROME},${HIDDEN},.accesshide,.sr-only,input,select,textarea,button`);
  const range = document.createRange();
  range.selectNodeContents(body);
  const plain = extractSelectedContent(range, skip, 1, (e) => byWrapper.has(e) ? '' : null, true);
  if (/\[P\d+\]/.test(plain.text) || plain.text.includes(CLOZE_SPEC_HEADER)) return unsupported();
  const content = extractSelectedContent(range, skip, 1, (e) => byWrapper.get(e) ?? null, true);
  const passage = normalizeExtracted(content.text);
  if (parts.some((p) => !passage.includes(`[${p.spec.id}]`))) return unsupported();
  const spec = { parts: parts.map((p) => p.spec) };
  return { question, parts, spec, passage, text: `${passage}\n\n${CLOZE_SPEC_HEADER}\n${JSON.stringify(spec)}`, images: content.images, hiddenExcluded: content.hiddenExcluded };
}

export function readCloze(question: Element, host: HTMLElement): ClozeQuestion | ReadError {
  const result = read(question, host);
  return 'error' in result || result.parts.some((p) => !p.spec.filled) ? result : message('Все части Cloze уже заполнены');
}

function sameStructure(saved: ClozeQuestion, now: ClozeQuestion): boolean {
  return saved.question === now.question && saved.passage === now.passage && sameSelectedImages(saved.images, now.images) &&
    saved.parts.length === now.parts.length && saved.parts.every((p, i) => {
      const n = now.parts[i];
      return !!n && p.wrapper === n.wrapper && p.spec.kind === n.spec.kind && sameElements(p.controls, n.controls) &&
        sameElements(p.names, n.names) && sameElements(p.ids, n.ids) && sameElements(p.forms, n.forms) && sameElements(p.allOptions, n.allOptions) &&
        p.options.length === n.options.length && p.options.every((o, j) => o.node === n.options[j]?.node && o.text === n.options[j]?.text && o.value === n.options[j]?.value);
    });
}

/** All response validation happens before the first write. Page events can still interrupt application. */
export function applyCloze(saved: ClozeQuestion, answers: ClozeAnswer[], host: HTMLElement): { ok: true } | { ok: false; message: string } {
  const parsed = parseCloze(JSON.stringify({ parts: answers }), saved.spec);
  if (!parsed.ok) return { ok: false, message: 'Ответ не подходит к частям Cloze' };
  const expected = new Map(saved.parts.flatMap((p) => p.controls.map((c, i) => [c, p.states[i]!] as const)));
  const unchanged = (): boolean => {
    const now = saved.question.isConnected ? read(saved.question, host) : null;
    return !!now && !('error' in now) && sameStructure(saved, now) && [...expected].every(([c, s]) => c.value === s.value && state(c).checked === s.checked);
  };
  if (!unchanged()) return { ok: false, message: 'Вопрос или ручной ответ изменился' };
  const owners = new Map([...expected.keys()].map((c) => [c, ownerOf(c, saved.question)]));
  const labelsOf = (c: Control): Element[] => (c instanceof HTMLInputElement ? Array.from(c.labels ?? []) : []);
  const canWrite = (c: Control): boolean => {
    const owner = owners.get(c);
    return !!owner && writable(c, owner, labelsOf(c));
  };
  if (![...expected.keys()].every(canWrite)) return { ok: false, message: 'Поле Cloze недоступно для ввода. Ответьте вручную' };
  let done = 0;
  const interrupted = (): { ok: false; message: string } => ({ ok: false, message: `Заполнение Cloze прервано: выполнено действий ${done}. Проверьте ответ` });
  for (const answer of parsed.value) {
    const part = saved.parts.find((p) => p.spec.id === answer.partId)!;
    const operations = 'value' in answer ? [{ node: part.controls[0]!, value: answer.value }]
      : answer.optionIds.map((id) => ({ node: part.options.find((o) => o.id === id)!.node, value: undefined }));
    for (const op of operations) {
      if (!unchanged()) return interrupted();
      if (op.node instanceof HTMLOptionElement) {
        const select = part.controls[0] as HTMLSelectElement;
        if (!canWrite(select) || !sameOption(select, planOption(op.node))) return interrupted();
        expected.set(select, { value: op.node.value, checked: false });
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex')?.set;
        if (!setter) return interrupted();
        setter.call(select, op.node.index);
        select.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        select.dispatchEvent(new Event('change', { bubbles: true }));
      } else if (op.node instanceof HTMLInputElement) {
        if (!canWrite(op.node)) return interrupted();
        if (op.value !== undefined) {
          expected.set(op.node, { value: op.value, checked: false });
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
          if (!setter) return interrupted();
          setter.call(op.node, op.value);
          op.node.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
          op.node.dispatchEvent(new Event('change', { bubbles: true }));
        } else {
          expected.set(op.node, { value: op.node.value, checked: true });
          op.node.click();
        }
      }
      done++;
      if (!unchanged()) return interrupted();
    }
  }
  return { ok: true };
}
