// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyOrdering, readOrdering, type OrderingQuestion } from '../../src/content/ordering';
import { parseOrder, quoteOrderSpec, ORDER_SPEC_HEADER } from '../../src/shared/orderingReply';

const host = document.createElement('div');
beforeEach(() => {
  document.body.id = '';
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
    return (this.closest('[hidden]') ? [] : [{ width: 10, height: 10 }]) as unknown as DOMRectList;
  });
});
function fixture(widget = true): OrderingQuestion {
  const keys = ['a', 'b', 'c'].map((c) => `ordering_item_${c.repeat(32)}`);
  document.body.innerHTML = `<form><div class="que ordering deferredfeedback notyetanswered"><div class="qtext"><p>Put numbers in ascending order.</p>
    <div class="ablock"><div class="answer ordering"><ul class="sortablelist active">${['3', '1', '2'].map((text, i) =>
    `<li class="sortableitem" id="${keys[i]}"><div data-itemcontent>${text}</div><button type="button" data-action="move-backward">Up</button><button type="button" data-action="move-forward">Down</button></li>`).join('')}</ul></div></div>
    <input type="hidden" name="qtest:1_response_42" value="${keys.join(',')}"></div></div></form>`;
  const q = document.querySelector('.que')!;
  const list = q.querySelector('ul')!;
  const response = q.querySelector<HTMLInputElement>('input')!;
  if (widget) list.addEventListener('click', (e) => {
    const button = (e.target as Element).closest('button');
    const item = button?.closest('li');
    if (item && button?.dataset.action === 'move-backward' && item.previousElementSibling) {
      list.insertBefore(item, item.previousElementSibling);
      response.value = [...list.children].map((c) => c.id).join(',');
    }
  });
  const result = readOrdering(q, host);
  if ('error' in result) throw new Error(result.error);
  return result;
}
describe('core Ordering control contract', () => {
  it('reads public text and IDs, moves through buttons, and verifies serialized state', () => {
    const q = fixture();
    expect(q.text).not.toContain('ordering_item_');
    expect(q.spec.items.map((i) => i.text)).toEqual(['3', '1', '2']);
    expect(applyOrdering(q, ['I2', 'I3', 'I1'], host)).toEqual({ ok: true });
    expect([...q.list.children].map((n) => n.querySelector('[data-itemcontent]')!.textContent)).toEqual(['1', '2', '3']);
    expect(q.response.value).toBe([...q.list.children].map((n) => n.id).join(','));
    expect(readOrdering(q.question, host)).toHaveProperty('error');
  });
  it('rejects malformed permutations before a move', () => {
    const q = fixture(); const before = q.response.value;
    for (const order of [['I1', 'I1', 'I2'], ['I1'], ['I1', 'I2', 'I9']]) expect(applyOrdering(q, order, host).ok).toBe(false);
    expect(q.response.value).toBe(before);
    expect(quoteOrderSpec(`${ORDER_SPEC_HEADER}\n${JSON.stringify(q.spec)}`)).toEqual(q.spec);
    expect(parseOrder('{"order":null}', q.spec)).toMatchObject({ problem: 'no_answer' });
  });
  it('refuses a stale item, changed label or serialized state', () => {
    let q = fixture(); q.items[0]!.content.textContent = 'changed';
    expect(applyOrdering(q, ['I2', 'I3', 'I1'], host).ok).toBe(false);
    q = fixture(); q.response.value = '';
    expect(applyOrdering(q, ['I2', 'I3', 'I1'], host).ok).toBe(false);
    q = fixture(); q.items[0]!.node.replaceWith(q.items[0]!.node.cloneNode(true));
    expect(applyOrdering(q, ['I2', 'I3', 'I1'], host).ok).toBe(false);
  });
  it('does not pretend an uninitialized widget moved and never writes its hidden value', () => {
    const q = fixture(false); const before = q.response.value;
    expect(applyOrdering(q, ['I2', 'I3', 'I1'], host).ok).toBe(false);
    expect(q.response.value).toBe(before);
  });
  it('protects saved attempts, review pages and old widgets without buttons', () => {
    let q = fixture(); q.question.classList.remove('notyetanswered');
    expect(readOrdering(q.question, host)).toHaveProperty('error');
    q = fixture(); document.body.id = 'page-mod-quiz-review';
    expect(readOrdering(q.question, host)).toHaveProperty('error');
    document.body.id = ''; q = fixture(); q.items[0]!.buttons.forEach((b) => b.remove());
    expect(readOrdering(q.question, host)).toHaveProperty('error');
  });
});
