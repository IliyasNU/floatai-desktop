import { describe, expect, it, vi } from 'vitest';
import page2 from '../fixtures/moodle-uia-2.json';
import page3 from '../fixtures/moodle-uia-3.json';
import page4 from '../fixtures/moodle-uia-4.json';
import page8 from '../fixtures/moodle-uia-8.json';
import { moodleMessages, parseMoodleAnswer, readQuestions, walk, type UiaNode } from '../../src/core/moodle';
import { MoodleService } from '../../src/main/moodle';
import type { HelperClient } from '../../src/platform/windows/helperClient';
import type { WindowFacts } from '../../src/core/target';

const copy = (p: unknown) => structuredClone(p) as UiaNode;
const raw = (answers: unknown, reason = 'test') => JSON.stringify({ answers, reason });
const one = () => readQuestions(copy(page2))[0]!;
const window: WindowFacts = { hwnd: '123', pid: 5, process: 'chrome', title: 'test', className: '', elevated: false };
describe('Moodle accessibility adapter', () => {
  it('extracts three real Moodle questions without neighboring answer groups', () => {
    const qs = readQuestions(copy(page2));
    expect(qs).toHaveLength(3);
    expect(qs.map((q) => q.fields.map((f) => f.kind))).toEqual([['one'], ['many'], ['text']]);
    expect(qs.map((q) => q.reason)).toEqual([undefined, undefined, undefined]);
    expect(qs[0]!.text).not.toContain('prime');
    expect(qs[1]!.fields[0]!.options).toEqual(['a. 2', 'b. 4', 'c. 5', 'd. 9']);
  });
  it('keeps number and unit radio fields separate', () => {
    const q = readQuestions(copy(page4)).find((q) => q.heading === 'Question 14')!;
    expect(q.fields.map((f) => f.kind)).toEqual(['text', 'one']);
    expect(q.fields[1]!.options).toEqual(['L', 'mL']);
  });
  it('keeps every Cloze subquestion separate', () => {
    const tree = copy(page8);
    for (const n of walk(tree)) if (n.type === 'ComboBox') n.options = ['0', 'Venus', 'Mars'];
    const qs = readQuestions(tree);
    expect(qs).toHaveLength(2);
    expect(qs[0]!.fields.map((f) => f.kind)).toEqual(['text', 'text', 'list', 'one', 'one', 'many', 'many']);
    expect(qs[0]!.reason).toBeUndefined();
  });
  it('preserves legitimate zero list labels', () => {
    const tree = copy(page3);
    for (const n of walk(tree)) if (n.type === 'ComboBox') n.options = ['0', 'Mars'];
    const q = readQuestions(tree)[0]!;
    expect(q.reason).toBeUndefined();
    const answer = parseMoodleAnswer(raw(q.fields.map((f) => ({ field: f.id, value: '1' }))), q);
    expect(answer.actions.every((a) => a.value === '0')).toBe(true);
  });
  it.each(['password', 'disabled', 'readOnly', 'truncated'] as const)('refuses %s fields', (flag) => {
    const tree = copy(page2);
    [...walk(tree)].find((n) => n.type === 'RadioButton')![flag] = true;
    expect(readQuestions(tree)[0]!.reason).toBeTruthy();
  });
  it.each(['RadioButton', 'CheckBox', 'Edit'])('protects existing %s answers', (type) => {
    const tree = copy(page2);
    const n = [...walk(tree)].find((n) => n.type === type)!;
    if (type === 'Edit') n.value = 'keep this';
    else if (type === 'CheckBox') n.toggle = 'On';
    else n.selected = true;
    expect(readQuestions(tree).find((q) => q.fields.some((f) => f.controls.includes(n)))!.reason).toBeTruthy();
  });
  it('refuses duplicate list labels and missing options', () => {
    const tree = copy(page3);
    expect(readQuestions(tree)[0]!.reason).toBeTruthy();
    for (const n of walk(tree)) if (n.type === 'ComboBox') n.options = ['Mars', 'Mars'];
    expect(readQuestions(tree)[0]!.reason).toContain('одинаковые');
  });
  it('does not send runtime identifiers or neighboring questions to the model', () => {
    const messages = JSON.stringify(moodleMessages(one(), 'course definition'));
    expect(messages).toContain('course definition');
    expect(messages).not.toContain('q8:3_answer0');
    expect(messages).not.toContain('runtimeId');
    expect(messages).not.toContain('prime');
  });
  it('maps one and many answers to exact control identities', () => {
    const a = parseMoodleAnswer(raw([{ field: 'F1', value: '2' }]), one());
    expect(a.actions[0]!.aid).toBe('q8:3_answer1');
    const q = readQuestions(copy(page2))[1]!;
    expect(parseMoodleAnswer(raw([{ field: 'F1', value: [1, 3] }]), q).actions.map((a) => a.aid)).toEqual(['q8:4_choice0', 'q8:4_choice2']);
  });
  it.each([[], [{ field: 'F9', value: '1' }], [{ field: 'F1', value: '0' }], [{ field: 'F1', value: '4' }], [{ field: 'F1', value: [1, 2] }]].map((a) => ({ a })))('rejects invalid or unknown answers: $a', ({ a }) => {
    expect(() => parseMoodleAnswer(raw(a), one())).toThrow();
  });
  it('refuses insufficient data, prose, and duplicate checkbox selections', () => {
    expect(() => parseMoodleAnswer(raw(null, 'Need a rule'), one())).toThrow('Need a rule');
    expect(() => parseMoodleAnswer('choose Mars', one())).toThrow();
    expect(() => parseMoodleAnswer(raw([{ field: 'F1', value: [1, 1] }]), readQuestions(copy(page2))[1]!)).toThrow();
  });
});

describe('Moodle main-process workflow', () => {
  function setup() {
    const request = vi.fn().mockResolvedValue({ tree: copy(page2), token: 'snapshot-token' });
    const enter = vi.fn().mockResolvedValue(undefined);
    const ask = vi.fn().mockResolvedValue({ ok: true, content: raw([{ field: 'F1', value: '1' }]), truncated: false, refusal: false, durationMs: 1 });
    const service = new MoodleService({ request } as unknown as HelperClient, enter, ask);
    return { request, enter, ask, service };
  }
  it('binds a model reply to a one-shot snapshot; renderer cannot name controls', async () => {
    const { service, request, ask } = setup();
    const page = await service.read(window);
    const answer = await service.solve(page.id, 'Q1', '');
    expect(ask).toHaveBeenCalledOnce();
    request.mockResolvedValueOnce({ complete: true, applied: 1 });
    expect(await service.apply(answer.id)).toEqual({ complete: true, applied: 1 });
    expect(request).toHaveBeenLastCalledWith('moodleApply', expect.objectContaining({ token: 'snapshot-token', actions: [expect.objectContaining({ aid: 'q8:3_answer0' })] }), 45000);
    await expect(service.apply(answer.id)).rejects.toThrow('устарел');
  });
  it('invalidates answers on a new read and on failed application', async () => {
    const { service, request } = setup();
    let page = await service.read(window);
    const old = await service.solve(page.id, 'Q1', '');
    page = await service.read(window);
    await expect(service.apply(old.id)).rejects.toThrow();
    const current = await service.solve(page.id, 'Q1', '');
    request.mockRejectedValueOnce(new Error('changed'));
    await expect(service.apply(current.id)).rejects.toThrow('changed');
    await expect(service.apply(current.id)).rejects.toThrow('устарел');
  });
  it('never produces an applicable result after cancellation', async () => {
    const { service, ask } = setup();
    const page = await service.read(window);
    ask.mockImplementationOnce(async () => { service.cancel(); return { ok: true, content: raw([{ field: 'F1', value: '1' }]), durationMs: 1 }; });
    await expect(service.solve(page.id, 'Q1', '')).rejects.toThrow('отменён');
  });
  it('rejects an incomplete subtree even before the first question heading', async () => {
    const { service, request, ask } = setup();
    const tree = copy(page2);
    tree.children!.unshift({ type: 'Group', name: '', aid: '', cls: '', rid: 'missing', truncated: true });
    request.mockResolvedValueOnce({ tree, token: 'incomplete' });
    await expect(service.read(window)).rejects.toThrow('не полностью');
    expect(ask).not.toHaveBeenCalled();
  });
});
