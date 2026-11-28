import { decodeTextEntities, ESSAY_SPEC_HEADER, validEssayText, visibleWordLimits, type EssaySpec } from '../shared/essayReply';
import { readQuestionCondition, sameQuestionCondition, writeFieldReply, type QuestionCondition } from './fieldReply';
import { isVisible, type ReadError } from './listControls';

export interface EssayQuestion {
  question: Element; field: HTMLTextAreaElement; name: string; form: HTMLFormElement | null;
  condition: QuestionCondition; conditionNode: Element; spec: EssaySpec; text: string;
  editor?: { iframe: HTMLIFrameElement; body: HTMLElement; snapshot: string };
}
const fingerprint = (e: Element): string => new XMLSerializer().serializeToString(e);
function emptyEditor(body: HTMLElement): boolean {
  return !body.textContent?.trim() && Array.from(body.querySelectorAll('*')).every((e) => ['P', 'BR'].includes(e.tagName) &&
    Array.from(e.attributes).every((a) => a.name === 'data-mce-bogus'));
}
export function readEssay(question: Element, host: HTMLElement): EssayQuestion | ReadError {
  const bad = (error = 'Этот редактор эссе пока не поддерживается. Ответьте вручную'): ReadError => ({ error });
  if (!question.matches('.que.essay') || question.querySelector('.que') || question.parentElement?.closest('.que') ||
    document.body.id === 'page-mod-quiz-review' || question.querySelectorAll('.qtext').length !== 1) return bad();
  const fields = question.querySelectorAll<HTMLTextAreaElement>('.answer textarea');
  const field = fields[0];
  if (fields.length !== 1 || !field || !/^q[^:]+:\d+_answer$/.test(field.name) || field.matches(':disabled,[readonly]') ||
    field.form !== question.closest('form')) return bad();
  const condition = readQuestionCondition(question, host);
  if (!condition.text || condition.text.includes(ESSAY_SPEC_HEADER)) return bad();
  const spec = visibleWordLimits(condition.text);
  if ((spec.minWords ?? 0) > (spec.maxWords ?? Infinity)) return bad('В условии противоречивые лимиты слов');
  const result: EssayQuestion = { question, field, name: field.name, form: field.form, condition, conditionNode: question.querySelector('.qtext')!,
    spec, text: `${condition.text}\n\n${ESSAY_SPEC_HEADER}\n${JSON.stringify(spec)}` };
  if (field.matches('.qtype_essay_plain,.qtype_essay_monospaced') && isVisible(field)) {
    return field.value === '' ? result : bad('Текст эссе или шаблон уже заполнен. Продолжите вручную');
  }
  const frames = question.querySelectorAll<HTMLIFrameElement>('.qtype_essay_editor .tox-edit-area__iframe');
  const iframe = frames[0];
  if (frames.length !== 1 || !iframe || iframe.id !== `${field.id}_ifr` || !isVisible(iframe)) return bad();
  try {
    const body = iframe.contentDocument?.body;
    if (!body || body.id !== 'tinymce' || body.getAttribute('contenteditable') !== 'true' || !emptyEditor(body) || field.value.trim()) {
      return bad('Черновик или шаблон редактора уже заполнен, либо редактор ещё не готов');
    }
    return { ...result, editor: { iframe, body, snapshot: fingerprint(body) } };
  } catch { return bad('Редактор расположен в недоступном фрейме. Ответьте вручную'); }
}

export function watchEssayEdits(saved: EssayQuestion, changed: AbortController): void {
  const source = saved.editor?.body ?? saved.field;
  for (const type of ['input', 'change', 'keydown']) source.addEventListener(type, () => changed.abort(), { capture: true, signal: changed.signal });
  if (saved.editor) {
    const observer = new MutationObserver(() => changed.abort());
    observer.observe(saved.editor.body, { subtree: true, childList: true, characterData: true, attributes: true });
    changed.signal.addEventListener('abort', () => observer.disconnect(), { once: true });
  }
}
/** Decode only expected plain paragraphs for equality checks; no HTML is parsed or inserted. */
export function plainEditorValue(html: string): string | null {
  if (/<\/?(?!p\b|br\b)[a-z][^>]*>/i.test(html)) return null;
  return decodeTextEntities(html.replace(/<br\b[^>]*>/gi, '\n').replace(/<\/p\s*>/gi, '\n\n').replace(/<p\b[^>]*>/gi, '')).trim();
}
function editorText(body: HTMLElement): string {
  const read = (n: Node): string => n.nodeType === Node.TEXT_NODE ? n.textContent ?? '' : n.nodeType === Node.ELEMENT_NODE && (n as Element).tagName === 'BR' ? '\n'
    : Array.from(n.childNodes, read).join('') + (n.nodeType === Node.ELEMENT_NODE && (n as Element).tagName === 'P' ? '\n\n' : '');
  return read(body).trim();
}

/** TinyMCE 7.3 core Moodle adapter: mutate its same-origin editable DOM, then native blur saves the backing textarea. */
export async function applyEssay(saved: EssayQuestion, text: string, host: HTMLElement, signal: AbortSignal): Promise<{ ok: true } | { ok: false; message: string }> {
  const url = location.href;
  const current = saved.question.isConnected ? readEssay(saved.question, host) : null;
  const bad = (message = 'Вопрос или черновик изменился'): { ok: false; message: string } => ({ ok: false, message });
  if (signal.aborted || !current || 'error' in current || current.field !== saved.field || current.name !== saved.name || current.form !== saved.form ||
    current.conditionNode !== saved.conditionNode || !sameQuestionCondition(current.condition, saved.condition) || !validEssayText(text, saved.spec)) return bad();
  if (!saved.editor) return writeFieldReply(saved.field, { text, choices: [] }, [], host).ok ? { ok: true } : bad('Не удалось вписать черновик');
  const { iframe, body, snapshot } = saved.editor;
  if (current.editor?.iframe !== iframe || current.editor.body !== body || fingerprint(body) !== snapshot) return bad();
  const before = new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: text });
  if (!body.dispatchEvent(before)) return bad('Редактор не разрешил вставку');
  const stillEmpty = (): boolean => {
    const next = readEssay(saved.question, host);
    return !signal.aborted && saved.question.isConnected && !('error' in next) && next.field === saved.field &&
      next.name === saved.name && next.form === saved.form && next.editor?.iframe === iframe && next.editor.body === body &&
      next.conditionNode === saved.conditionNode && sameQuestionCondition(next.condition, saved.condition);
  };
  if (!stillEmpty() || fingerprint(body) !== snapshot) return bad();
  body.focus();
  if (!stillEmpty()) return bad();
  const paragraphs = text.trim().split(/\n{2,}/).map((paragraph) => {
    const p = body.ownerDocument.createElement('p');
    paragraph.split('\n').forEach((line, i) => { if (i) p.append(body.ownerDocument.createElement('br')); p.append(body.ownerDocument.createTextNode(line)); });
    return p;
  });
  body.replaceChildren(...paragraphs);
  body.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: text }));
  body.dispatchEvent(new Event('change', { bubbles: true }));
  // Moodle's pinned Tiny integration calls editor.save() on editor blur. Never write its hidden textarea ourselves.
  const condition = saved.conditionNode as HTMLElement;
  const oldTab = condition.getAttribute('tabindex');
  condition.setAttribute('tabindex', '-1'); condition.focus({ preventScroll: true });
  if (oldTab === null) condition.removeAttribute('tabindex'); else condition.setAttribute('tabindex', oldTab);
  condition.blur();
  const start = performance.now();
  while (performance.now() - start < 1500) {
    if (signal.aborted || location.href !== url || document.visibilityState !== 'visible' || !saved.field.isConnected || saved.field.form !== saved.form || saved.field.name !== saved.name || saved.question.querySelector('.qtext') !== saved.conditionNode || !saved.question.isConnected || iframe.contentDocument?.body !== body || editorText(body) !== text.trim() ||
      !sameQuestionCondition(readQuestionCondition(saved.question, host), saved.condition)) return bad('Черновик изменился во время вставки. Проверьте редактор');
    if (plainEditorValue(saved.field.value) === text.trim()) return { ok: true };
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  return bad('Черновик виден в редакторе, но его сохранение не подтверждено. Проверьте вручную');
}
