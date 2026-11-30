import { describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { readQuestions, parseMoodleAnswer, moodleMessages, type UiaNode } from '../../src/core/moodle';
import { MoodleService } from '../../src/main/moodle';
import type { HelperClient } from '../../src/platform/windows/helperClient';
import { ClickMode } from '../../src/main/clickMode';
import { HelperError } from '../../src/platform/windows/helperClient';
const node = (type: string, aid: string, name = '', extra: Partial<UiaNode> = {}): UiaNode => ({ type, aid, name, rid: aid || name, cls: '', ...extra });
const form = (...children: UiaNode[]) => node('Group', 'responseform', '', { children: [node('Text', '', 'Question 1', { cls: 'no' }), node('Text', '', 'Solve the question.'), ...children] });
const reply = (values: unknown[]) => JSON.stringify({ answers: values.map((value, i) => ({ field: `F${i + 1}`, value })), reason: 'test' });
const rich = (text = '') => node('Group', 'tinymce', 'Essay', { rich: true, frameAid: 'q1:1_answer_id_ifr', editable: true, editorText: text, editorHasContent: !!text, cls: 'mce-content-body' });
const drop = (place: number) => node('Group', '', `drop${place}`, { cls: `drop place${place} group1`, focusable: true });
const drag = (choice: number, infinite = false) => node('Group', '', `drag${choice}`, { cls: `draghome choice${choice} group1 unplaced${infinite ? ' infinite' : ''}`, children: [node('Text', '', `Item ${choice}`)] });
describe('advanced Moodle adapters', () => {
  it('binds flattened image labels only when the following nodes reproduce the accessible name', () => {
    // Shape seen in Chrome when Moodle's label wrapper is flattened: numbering text, then the picture.
    const q = readQuestions(form(node('RadioButton', 'q1:1_answer0', 'a. 2sedscee'), node('Text', '', 'a.'), node('Image', '', '2sedscee'), node('RadioButton', 'q1:1_answer1', 'b. 3sedscee'), node('Text', '', 'b.'), node('Image', '', '3sedscee')))[0]!;
    expect(q.reason).toBeUndefined();
    expect(q.imageLabels[0]).toContain('F1, option 1 (a.)');
    expect(q.imageLabels[1]).toContain('F1, option 2 (b.)');
    expect(q.fields[0]!.options).toEqual(['a. [Image I1]', 'b. [Image I2]']);
    // Duplicate alt texts no longer fall back to "question text".
    const repeated = readQuestions(form(node('RadioButton', 'q1:1_answer0', 'a. repeated'), node('Text', '', 'a.'), node('Image', '', 'repeated'), node('RadioButton', 'q1:1_answer1', 'b. repeated'), node('Text', '', 'b.'), node('Image', '', 'repeated')))[0]!;
    expect(repeated.reason).toBeUndefined();
    expect(repeated.imageLabels[0]).toContain('F1, option 1 (a.)'); expect(repeated.imageLabels[1]).toContain('F1, option 2 (b.)');
    // A picture after the choices that no label accounts for is refused, never assigned by order.
    const stray = readQuestions(form(node('RadioButton', 'q1:1_answer0', 'a. Red'), node('Text', '', 'a. Red'), node('RadioButton', 'q1:1_answer1', 'b. Blue'), node('Text', '', 'b. Blue'), node('Image', '', 'mystery')))[0]!;
    expect(stray.reason).toContain('связать');
  });

  it('requests a most-likely answer without mandatory course definitions, while retaining null validation', () => {
    const q = readQuestions(form(node('RadioButton', 'q1:1_answer0', 'Unintentional mistake'), node('RadioButton', 'q1:1_answer1', 'Repeated misconduct')))[0]!;
    q.text = 'Which best describes a Category A violation?';
    const system = moodleMessages(q, '')[0]!.content as string;
    expect(system).toContain('select the most likely answer');
    expect(system).toContain('Missing institution-specific definitions or category names alone are not a reason to abstain');
    expect(system).toContain('this is an estimate, not verified course policy');
    expect(system).not.toContain('Do not invent institutional rules');
    expect(parseMoodleAnswer(reply(['1']), q).actions).toHaveLength(1);
    expect(() => parseMoodleAnswer(JSON.stringify({ answers: null, reason: 'Image unreadable' }), q)).toThrow('Image unreadable');
  });

  it('protects rich drafts and passes paragraphs as plain text to the exact editor', () => {
    expect(readQuestions(form(rich('keep draft')))[0]!.reason).toContain('текст');
    const q = readQuestions(form(rich()))[0]!;
    expect(q.fields[0]!.kind).toBe('essay');
    expect(parseMoodleAnswer(reply(['One paragraph.\nSecond paragraph.']), q).actions[0]).toMatchObject({ kind: 'rich', scope: 'q1:1_answer_id_ifr', rid: 'tinymce' });
  });
  it('refuses a rich editor that cannot confirm editability', () => {
    expect(readQuestions(form({ ...rich(), editable: false }))[0]!.reason).toContain('ввода');
  });
  it('labels pictures by answer option and never sends UIA IDs', () => {
    const image = node('Image', '', 'Option picture');
    const tree = form(node('RadioButton', 'q1:1_answer0', 'a.'), node('Group', 'q1:1_answer0_label', '', { children: [image] }), node('RadioButton', 'q1:1_answer1', 'b.'));
    const q = readQuestions(tree)[0]!;
    expect(q.reason).toBeUndefined(); expect(q.imageLabels[0]).toContain('F1, option 1');
    const messages = moodleMessages(q, '', [{ kind: 'image', source: q.imageLabels[0]!, data: 'data:image/png;base64,AA==' }]);
    expect(JSON.stringify(messages)).toContain('image_url'); expect(JSON.stringify(messages)).not.toContain('q1:1_answer0');
  });
  it('keeps nonreusable drag identities unique across blanks', () => {
    const q = readQuestions(form(drop(1), drop(2), drag(1), drag(2)))[0]!;
    expect(q.reason).toBeUndefined();
    expect(() => parseMoodleAnswer(reply(['1', '1']), q)).toThrow('повторно');
    expect(parseMoodleAnswer(reply(['2', '1']), q).actions.map((a) => a.choiceRid)).toEqual(['drag2', 'drag1']);
  });
  it('allows explicitly reusable drag items', () => {
    const q = readQuestions(form(drop(1), drop(2), drag(1, true)))[0]!;
    expect(parseMoodleAnswer(reply(['1', '1']), q).actions).toHaveLength(2);
  });
  it('does not use a drag label as a question click target', () => {
    const q = readQuestions(form(drop(1), drag(1)))[0]!;
    expect(q.clickTargets).toEqual(['Solve the question.']);
  });
  it('accepts only complete order permutations', () => {
    const q = readQuestions(form(node('List', 'id_sortable_1', '', { cls: 'sortablelist active', children: [node('ListItem', 'item1', 'B'), node('ListItem', 'item2', 'A')] })))[0]!;
    expect(parseMoodleAnswer(reply([[2, 1]]), q).actions[0]!.value).toBe('["item2","item1"]');
    expect(() => parseMoodleAnswer(reply([[2]]), q)).toThrow(); expect(() => parseMoodleAnswer(reply([[1, 1]]), q)).toThrow();
  });
  it('bounds marker positions and repetition count', () => {
    const q = readQuestions(form(node('Image', '', 'background', { cls: 'dropbackground' }), node('Group', '', 'marker1', { cls: 'marker choice1 dragno2 unneeded', children: [node('Text', '', 'Centre')] })))[0]!;
    expect(q.reason).toBeUndefined();
    expect(parseMoodleAnswer(reply([[{ x: .25, y: .55 }, { x: .75, y: .55 }]]), q).actions[0]!.kind).toBe('marker');
    expect(() => parseMoodleAnswer(reply([[{ x: 3, y: .5 }]]), q)).toThrow();
    expect(() => parseMoodleAnswer(reply([[{ x: .5, y: .5 }, { x: .5, y: .5 }]]), q)).toThrow();
  });
});
describe('operation state', () => {
  it('shows the actual solve failure in click mode and does not apply or retry', async () => {
    vi.useFakeTimers();
    const window = { hwnd: '1', pid: 2, process: 'chrome', elevated: false, title: '', className: '' };
    const request = vi.fn().mockResolvedValueOnce({}).mockResolvedValueOnce({ sequence: 1, click: { window, sequence: 1, hits: ['question'], ageMs: 1 } }).mockResolvedValue({ sequence: 1 });
    const service = { active: false, cancel: vi.fn(), read: vi.fn().mockResolvedValue({ id: 'page', selected: 'Q1', questions: [{ id: 'Q1', imageCount: 0 }] }), solve: vi.fn().mockRejectedValue(new Error('Image unreadable')), apply: vi.fn() };
    const emit = vi.fn();
    const mode = new ClickMode({ request, idle: true, sessionId: 1 } as unknown as HelperClient, service as unknown as MoodleService, emit, vi.fn(), () => false);
    try {
      await mode.configure(true, true); await vi.advanceTimersByTimeAsync(450);
      expect(emit).toHaveBeenCalledWith({ type: 'moodle-status', message: 'Ответ не применён: Image unreadable' });
      expect(service.solve).toHaveBeenCalledTimes(1); expect(service.apply).not.toHaveBeenCalled();
    } finally { mode.stop(); vi.useRealTimers(); }
  });

  it('ignores a stale poll failure after click mode was reconfigured', async () => {
    vi.useFakeTimers();
    let rejectPoll: (error: Error) => void = () => undefined;
    const request = vi.fn().mockResolvedValueOnce({})
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectPoll = reject; }))
      .mockResolvedValue({ sequence: 0 });
    const disabled = vi.fn();
    const service = { cancel: vi.fn(), active: false };
    const click = new ClickMode({ request, idle: true, sessionId: 1 } as unknown as HelperClient, service as unknown as MoodleService, vi.fn(), vi.fn(), () => false, disabled);
    try {
      await click.configure(true, false);
      await vi.advanceTimersByTimeAsync(210);
      await click.configure(true, true);
      rejectPoll(new Error('Old poll failed'));
      await vi.advanceTimersByTimeAsync(210);
      expect(disabled).not.toHaveBeenCalled();
      expect(request.mock.calls.at(-1)?.[0]).toBe('mousePoll');
      expect(request).toHaveBeenCalledTimes(4);
    } finally { click.stop(); vi.useRealTimers(); }
  });
  it('does not let an old failed click configuration stop a newer one', async () => {
    vi.useFakeTimers();
    let rejectOld: (error: Error) => void = () => undefined;
    const request = vi.fn().mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectOld = reject; }))
      .mockResolvedValue({ sequence: 0 });
    const service = { cancel: vi.fn(), active: false };
    const click = new ClickMode({ request, idle: true, sessionId: 1 } as unknown as HelperClient, service as unknown as MoodleService, vi.fn(), vi.fn(), () => false);
    try {
      const older = click.configure(true, false);
      await click.configure(true, true);
      rejectOld(new Error('Old configuration failed'));
      await expect(older).resolves.toBeUndefined();
      await vi.advanceTimersByTimeAsync(210);
      expect(request).toHaveBeenCalledTimes(3);
      expect(request.mock.calls[2]?.[0]).toBe('mousePoll');
    } finally { click.stop(); vi.useRealTimers(); }
  });
  it('rejects snapshots from another helper session', async () => {
    const helper = { sessionId: 1, request: vi.fn().mockResolvedValue({ tree: form(node('Edit', 'q1:1_answer', 'Answer', { value: '' })), token: 'x' }) };
    const service = new MoodleService(helper as unknown as HelperClient, async () => undefined, vi.fn());
    const page = await service.read({ hwnd: '1', pid: 2, process: 'chrome', elevated: false, title: '', className: '' });
    helper.sessionId = 2;
    await expect(service.solve(page.id, 'Q1', '')).rejects.toThrow('перезапущен');
  });
  it('signals an in-progress application without queuing another helper request', async () => {
    let release: (value: unknown) => void = () => undefined;
    let cancelPath = '';
    const request = vi.fn().mockImplementation(async (cmd: string, args: { cancelFile?: string }) => {
      if (cmd === 'moodleRead') return { tree: form(node('Edit', 'q1:1_answer', 'Answer', { value: '' })), token: 'x' };
      cancelPath = args.cancelFile!;
      return new Promise((r) => { release = r; });
    });
    const service = new MoodleService({ request } as unknown as HelperClient, async () => undefined, async () => ({ ok: true, content: reply(['Paris']), durationMs: 1, truncated: false, refusal: false }));
    const page = await service.read({ hwnd: '1', pid: 2, process: 'chrome', elevated: false, title: '', className: '' });
    const answer = await service.solve(page.id, 'Q1', ''); const pending = service.apply(answer.id);
    await vi.waitFor(() => expect(cancelPath).not.toBe(''));
    service.cancel(); expect(existsSync(cancelPath)).toBe(true); expect(request).toHaveBeenCalledTimes(2);
    release({ complete: false, applied: 0 }); await pending; expect(existsSync(cancelPath)).toBe(false);
  });
  it('skips a slow click hit test without disabling the whole mode', async () => {
    vi.useFakeTimers();
    const request = vi.fn().mockResolvedValueOnce({}).mockRejectedValueOnce(new HelperError('watch_timeout', 'slow')).mockResolvedValue({ sequence: 0 });
    const service = { cancel: vi.fn(), active: false };
    const disabled = vi.fn();
    const emit = vi.fn();
    const click = new ClickMode({ request, idle: true, sessionId: 1 } as unknown as HelperClient, service as unknown as MoodleService, emit, vi.fn(), () => false, disabled);
    try {
      await click.configure(true, false); await vi.advanceTimersByTimeAsync(500);
      expect(request).toHaveBeenCalledTimes(3); expect(disabled).not.toHaveBeenCalled();
      expect(emit).toHaveBeenCalledWith({ type: 'moodle-status', message: expect.stringContaining('Кликните по условию ещё раз') });
    } finally { click.stop(); vi.useRealTimers(); }
  });
});
