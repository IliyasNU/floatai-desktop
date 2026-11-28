// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { applyEssay, plainEditorValue, readEssay, watchEssayEdits, type EssayQuestion } from '../../src/content/essay';
import { essayWordCount, parseEssay, quoteEssaySpec, ESSAY_SPEC_HEADER, visibleWordLimits } from '../../src/shared/essayReply';

const host = document.createElement('div');
const draft = 'Clear explanations help readers understand important ideas.';
beforeEach(() => {
  document.body.id = '';
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{ width: 10, height: 10 }] as unknown as DOMRectList);
});
function fixture(rich = false): EssayQuestion {
  document.body.innerHTML = `<form><div class="que essay"><div class="qtext"><p>Write 5-12 words about clear explanations.</p></div><div class="answer"><div class="qtype_essay_editor"><textarea class="${rich ? '' : 'qtype_essay_plain'}" name="qtest:1_answer" id="qtest:1_answer_id"></textarea>${rich ? '<iframe class="tox-edit-area__iframe" id="qtest:1_answer_id_ifr"></iframe>' : ''}</div></div></div></form>`;
  if (rich) {
    const body = document.querySelector('iframe')!.contentDocument!.body;
    body.id = 'tinymce'; body.setAttribute('contenteditable', 'true');
    body.append(body.ownerDocument.createElement('p'));
  }
  const result = readEssay(document.querySelector('.que')!, host);
  if ('error' in result) throw new Error(result.error);
  return result;
}
it('recognises only visible word requirements and checks complete plain drafts', () => {
  expect(visibleWordLimits('Write 5–12 words.')).toEqual({ minWords: 5, maxWords: 12 });
  expect(visibleWordLimits('От 3 до 8 слов, не более 5 слов.')).toEqual({ minWords: 3, maxWords: 5 });
  expect(visibleWordLimits('ровно 4 слова')).toEqual({ minWords: 4, maxWords: 4 });
  expect(essayWordCount('one—two\nthree&nbsp;four')).toBe(4);
  expect(quoteEssaySpec(`${ESSAY_SPEC_HEADER}\n{"minWords":5,"maxWords":12}`)).toEqual({ minWords: 5, maxWords: 12 });
  expect(parseEssay(JSON.stringify({ text: draft }), { minWords: 5, maxWords: 12 })).toEqual({ ok: true, value: draft });
  expect(parseEssay('{"text":"Too short"}', { minWords: 5 }).ok).toBe(false);
  expect(parseEssay('{"text":"ok","selector":"textarea"}', {}).ok).toBe(false);
  expect(parseEssay('{"text":null,"reason":"Missing source"}', {})).toHaveProperty('problem', 'no_answer');
});
it('fills a plain essay with input and change events and preserves existing text/templates', async () => {
  const q = fixture(), events: string[] = [];
  for (const name of ['input', 'change']) q.field.addEventListener(name, () => events.push(name));
  expect(await applyEssay(q, draft, host, new AbortController().signal)).toEqual({ ok: true });
  expect(q.field.value).toBe(draft); expect(events).toEqual(['input', 'change']);
  expect(readEssay(q.question, host)).toHaveProperty('error');
  expect((await applyEssay(q, 'Replace', host, new AbortController().signal)).ok).toBe(false);
});
it('refuses an invalid draft, stale condition, readonly or uninitialised editor', async () => {
  let q = fixture();
  expect((await applyEssay(q, 'Short', host, new AbortController().signal)).ok).toBe(false);
  q.conditionNode.textContent = 'Different';
  expect((await applyEssay(q, draft, host, new AbortController().signal)).ok).toBe(false);
  q = fixture(); q.field.readOnly = true;
  expect(readEssay(q.question, host)).toHaveProperty('error');
  q = fixture(true); q.editor!.iframe.remove();
  expect(readEssay(q.question, host)).toHaveProperty('error');
});
it('records edit-and-undo in a plain field and in an editable frame', async () => {
  for (const rich of [false, true]) {
    const q = fixture(rich), changed = new AbortController();
    watchEssayEdits(q, changed);
    if (q.editor) {
      q.editor.body.firstChild!.textContent = 'edit'; q.editor.body.firstChild!.textContent = '';
      await Promise.resolve();
    } else { q.field.value = 'edit'; q.field.dispatchEvent(new Event('input')); q.field.value = ''; }
    expect(changed.signal.aborted).toBe(true);
  }
});
it('confirms a rich editor only through its native save and preserves nonempty frame content', async () => {
  const q = fixture(true);
  // Fake editor integration, not a claim of compatibility: the real Tiny blur is tested on the Moodle stand.
  q.editor!.body.addEventListener('input', () => { q.field.value = `<p>${draft}</p>`; });
  expect(await applyEssay(q, draft, host, new AbortController().signal)).toEqual({ ok: true });
  expect(q.editor!.body.textContent).toBe(draft);
  expect(plainEditorValue('<p>A &amp; B</p><p>C<br>D</p>')).toBe('A & B\n\nC\nD');
  expect(plainEditorValue('<script>bad</script>')).toBeNull();
  expect(readEssay(q.question, host)).toHaveProperty('error');
});


it('preserves text inserted by an editor handler during beforeinput', async () => {
  const q = fixture(true);
  q.editor!.body.addEventListener('beforeinput', () => { q.editor!.body.textContent = 'Page draft'; });
  expect((await applyEssay(q, draft, host, new AbortController().signal)).ok).toBe(false);
  expect(q.editor!.body.textContent).toBe('Page draft'); expect(q.field.value).toBe('');
});
