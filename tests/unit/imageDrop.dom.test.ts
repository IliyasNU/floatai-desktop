// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyImageDrop, readImageDrop, type ImageDropQuestion } from '../../src/content/imageDrop';
import type { Match } from '../../src/shared/answerReply';

const host = document.createElement('div');
const matches: Match[] = [{ slot: 'S1', item: 'I2' }, { slot: 'S2', item: 'I1' }];
beforeEach(() => {
  document.body.id = '';
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
    return (this.closest('[hidden]') ? [] : [{ width: 10, height: 10 }]) as unknown as DOMRectList;
  });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const left = this.matches('.place1') ? 40 : this.matches('.place2') ? 240 : 0;
    const top = this.matches('.dropzone') ? 80 : 0;
    const width = this.matches('.dropbackground') ? 400 : 80;
    const height = this.matches('.dropbackground') ? 200 : 30;
    return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) };
  });
});
function fixture(widget = true): ImageDropQuestion {
  document.body.innerHTML = `<form><div class="que ddimageortext"><div class="qtext"><p>Put Beta on the left and Alpha on the right.</p></div><div class="ddarea"><div class="droparea"><img class="dropbackground" src="data:image/png;base64,AA=="><div class="dropzones">
    <div class="dropzone place1 group1" tabindex="0"></div><div class="dropzone place2 group1" tabindex="0"></div></div></div><div class="draghomes"><div class="draghome dragplaceholder group1 choice1">Alpha</div><div class="draghome unplaced group1 choice1">Alpha</div><div class="draghome dragplaceholder group1 choice2">Beta</div><div class="draghome unplaced group1 choice2">Beta</div></div>
    <input type="hidden" class="placeinput place1 group1" name="qtest:1_p1" value=""><input type="hidden" class="placeinput place2 group1" name="qtest:1_p2" value=""></div></div></form>`;
  const q = document.querySelector('.que')!;
  const bg = q.querySelector('img')!;
  for (const [key, value] of [['naturalWidth', 400], ['naturalHeight', 200], ['complete', true]] as const) Object.defineProperty(bg, key, { configurable: true, value });
  if (widget) for (const [index, drop] of Array.from(q.querySelectorAll<HTMLElement>('.dropzone')).entries()) drop.addEventListener('keydown', (e) => {
    const key = (e as KeyboardEvent).key;
    const available = Array.from(q.querySelectorAll<HTMLElement>('.draghome.unplaced')).sort((a, b) => Number(/choice(\d+)/.exec(a.className)![1]) - Number(/choice(\d+)/.exec(b.className)![1]));
    const item = key === 'ArrowLeft' ? available.at(-1) : available[0];
    if (!item) return;
    const choice = /choice(\d+)/.exec(item.className)![1]!;
    item.classList.remove('unplaced'); item.classList.add('placed', `inplace${index + 1}`);
    q.querySelector<HTMLInputElement>(`input.place${index + 1}`)!.value = choice;
  });
  const result = readImageDrop(q, host);
  if ('error' in result) throw new Error(result.error);
  return result;
}
describe('public image-drop slots', () => {
  it('sends image and public slot geometry, then verifies native keyboard application', async () => {
    const q = fixture();
    expect(q.images).toHaveLength(1);
    expect(q.text).toContain('"x":0.1');
    expect(q.text).not.toMatch(/qtest|_p1|correctresponse/);
    expect(await applyImageDrop(q, matches, host, new AbortController().signal)).toEqual({ ok: true });
    expect(q.slots.map((s) => s.input.value)).toEqual(['2', '1']);
  });
  it('rejects incomplete plans, user edits and changed item text before any write', async () => {
    let q = fixture();
    expect((await applyImageDrop(q, matches.slice(0, 1), host, new AbortController().signal)).ok).toBe(false);
    expect(q.slots[0]!.input.value).toBe('');
    q = fixture(); q.slots[1]!.input.value = '1';
    expect((await applyImageDrop(q, matches, host, new AbortController().signal)).ok).toBe(false);
    q = fixture(); q.question.querySelector('.draghome.unplaced')!.textContent = 'changed';
    expect((await applyImageDrop(q, matches, host, new AbortController().signal)).ok).toBe(false);
  });
  it('does not write hidden answers for an unresponsive widget or an aborted request', async () => {
    let q = fixture(false);
    expect((await applyImageDrop(q, matches, host, new AbortController().signal)).ok).toBe(false);
    expect(q.slots.map((s) => s.input.value)).toEqual(['', '']);
    q = fixture(); const controller = new AbortController(); controller.abort();
    expect((await applyImageDrop(q, matches, host, controller.signal)).ok).toBe(false);
  });
  it('keeps a visible prefilled placement and fills only the other slot', async () => {
    const initial = fixture();
    const beta = initial.question.querySelector<HTMLElement>('.draghome.choice2.unplaced')!;
    beta.classList.remove('unplaced'); beta.classList.add('placed', 'inplace1');
    initial.slots[0]!.input.value = '2';
    const saved = readImageDrop(initial.question, host);
    if ('error' in saved) throw new Error(saved.error);
    expect(await applyImageDrop(saved, [matches[1]!], host, new AbortController().signal)).toEqual({ ok: true });
    expect(saved.slots.map((s) => s.input.value)).toEqual(['2', '1']);
  });
});
