import { describe, expect, it, vi } from 'vitest';
import data from '../fixtures/moodle-media-uia.json';
import { altText, moodleMessages, parseMoodleAnswer, readQuestions, walk, type UiaNode } from '../../src/core/moodle';
import { physicalCrop } from '../../src/core/geometry';
import { MoodleService } from '../../src/main/moodle';
import { ClickMode } from '../../src/main/clickMode';
import { HelperError, type HelperClient } from '../../src/platform/windows/helperClient';
import type { Attachment, MessagePart } from '../../src/core/types';

// Real Chrome UI Automation trees of the synthetic media quiz (tests/moodle-media.php) on the local Moodle 4.5 stand.
const pages = data.pages as unknown as Record<string, UiaNode>;
const question = (key: string) => readQuestions(structuredClone(pages[key]!))[0]!;
const reply = (values: unknown[]) => JSON.stringify({ answers: values.map((value, i) => ({ field: `F${i + 1}`, value })), reason: 'test' });
const flatMath = /[\u{1D400}-\u{1D7FF}∑∫−]/u;
const browser = { hwnd: '1', pid: 2, process: 'chrome', elevated: false, title: '', className: '' };

describe('pictures in real Moodle questions', () => {
  it('1: a picture in the question text with text options belongs to the question text', () => {
    const q = question('cond');
    expect(q.reason).toBeUndefined();
    expect(q.imageKinds).toEqual(['image']);
    expect(q.imageLabels[0]).toMatch(/Image I1 · question text · alt text "diagram"/);
    expect(q.text).toContain('What colour is the circle in the picture? [Image I1]');
    expect(q.fields[0]!.options).toEqual(['a. Red', 'b. Green', 'c. Blue']);
  });
  it('2: option pictures with meaningless file-name alts are bound to their own options', () => {
    const q = question('options');
    expect(q.reason).toBeUndefined();
    expect(q.fields[0]!.options).toEqual(['a. [Image I1]', 'b. [Image I2]', 'c. [Image I3]', 'd. [Image I4]']);
    expect(q.imageLabels.map((s) => s.split(' · ')[2])).toEqual(['F1, option 1 (a.)', 'F1, option 2 (b.)', 'F1, option 3 (c.)', 'F1, option 4 (d.)']);
    expect(q.imageLabels.some((s) => s.includes('question text'))).toBe(false);
  });
  it('3: pictures in both places, identical alts and two pictures in one option stay apart', () => {
    const q = question('both');
    expect(q.reason).toBeUndefined();
    expect(q.imageLabels.map((s) => s.split(' · ')[2])).toEqual(['question text', 'F1, option 1 (a.)', 'F1, option 2 (b.)', 'F1, option 3 (c.)', 'F1, option 3 (c.)']);
    expect(q.fields[0]!.options![2]).toBe('c. Two pictures [Image I4] and [Image I5]');
  });
  it('4: a picture with a number answer is sent with the empty field marker', () => {
    const q = question('number');
    expect(q.reason).toBeUndefined();
    expect(q.fields.map((f) => f.kind)).toEqual(['text']);
    expect(q.imageLabels[0]).toContain('question text');
    expect(parseMoodleAnswer(reply(['4']), q).actions[0]).toMatchObject({ kind: 'text', value: '4' });
  });
  it('5: several correct picture options map to the right checkboxes only', () => {
    const q = question('many');
    expect(q.reason).toBeUndefined();
    expect(q.fields[0]!.kind).toBe('many');
    // Chrome appends an offer to describe images whose alt is just "image"; it is not page content.
    expect(q.imageLabels[0]).toMatch(/alt text "image"$/);
    const aids = q.fields[0]!.controls.map((c) => c.aid);
    expect(parseMoodleAnswer(reply([[1, 3]]), q).actions.map((a) => a.aid)).toEqual([aids[0], aids[2]]);
    expect(() => parseMoodleAnswer(reply([[1, 5]]), q)).toThrow('Некорректный номер');
    expect(() => parseMoodleAnswer(reply([[2, 2]]), q)).toThrow('Некорректный номер');
  });
  it('keeps pictures at the start and end of a long question text out of the options', () => {
    const q = question('long');
    expect(q.reason).toBeUndefined();
    expect(q.imageLabels.map((s) => s.split(' · ')[2])).toEqual(['question text', 'question text']);
    expect(q.text.indexOf('[Image I2]')).toBeLessThan(q.text.indexOf('[F1]'));
  });
  it('captures the whole option area when Chrome hides a picture with an empty alt', () => {
    const q = question('noalt');
    expect(q.reason).toBeUndefined();
    expect(q.imageKinds).toEqual(['area', 'area']);
    expect(q.images.map((n) => n.aid)).toEqual(q.fields[0]!.controls.map((c) => `${c.aid}_label`));
    expect(q.fields[0]!.options).toEqual(['a. [Option area A1]', 'b. [Option area A2]']);
  });
  it('binds flattened labels by their accessible names and refuses an option without content', () => {
    const q = question('static-flattened-options');
    expect(q.imageLabels.map((s) => s.split(' · ')[2])).toEqual(['F1, option 1 (a.)', 'F1, option 3 (c.)', 'F1, option 3 (c.)', 'F2, option 1 (d.)']);
    expect(q.reason).toContain('нет текста или описания картинки');
  });
  it('never mixes pictures of neighbouring questions', () => {
    const a = structuredClone(pages.options!), b = structuredClone(pages.both!);
    const qs = readQuestions({ ...a, children: [...a.children!, ...b.children!] });
    expect(qs.map((q) => q.images.length)).toEqual([4, 5]);
    expect(qs[0]!.images.every((n) => n.rid.startsWith('options.'))).toBe(true);
    expect(qs[1]!.images.every((n) => n.rid.startsWith('both.'))).toBe(true);
    expect(qs[1]!.imageLabels[0]).toMatch(/^Question 3 · Image I1 · question text/);
  });
  it('labels every picture for the provider without automation identities', () => {
    const q = question('both');
    const images: Attachment[] = q.imageLabels.map((source) => ({ kind: 'image', source, data: 'data:image/png;base64,AA==' }));
    const parts = moodleMessages(q, '', images)[1]!.content as MessagePart[];
    expect(parts.filter((p) => p.type === 'image_url')).toHaveLength(5);
    parts.forEach((p, i) => { if (p.type === 'image_url') expect(parts[i - 1]).toEqual({ type: 'text', text: q.imageLabels[(i - 2) / 2] }); });
    expect(JSON.stringify(parts)).not.toMatch(/q\d+:\d+_|both\.\d+/);
  });
  it('strips only Chrome\'s image-description offer from alt texts', () => {
    expect(altText('image. Чтобы получить недостающие описания изображений, откройте контекстное меню.')).toBe('image');
    expect(altText('Graph of y = x. To get missing image descriptions, open the context menu.')).toBe('Graph of y = x');
    expect(altText('A real description.')).toBe('A real description.');
  });
});

describe('formulas in real Moodle questions', () => {
  it('keeps a plain-text equation as text without pictures', () => {
    const q = question('linear');
    expect(q.images).toHaveLength(0);
    expect(q.text).toContain('Solve 3x + 5 = 20. What is x?');
  });
  it.each(['fraction', 'root', 'nested', 'matrix', 'sum', 'similar', 'mixed', 'mathml'])('%s: sends each formula as one labelled picture, never as flat symbols', (key) => {
    const q = question(key);
    expect(q.reason).toBeUndefined();
    expect(q.imageKinds).toContain('formula');
    expect(q.text).not.toMatch(flatMath);
    expect(JSON.stringify(q.fields.map((f) => f.options))).not.toMatch(flatMath);
    for (const [i, kind] of q.imageKinds.entries()) if (kind === 'formula') expect(q.imageLabels[i]).toContain('rendered formula');
  });
  it('keeps the text around formulas', () => {
    expect(question('fraction').text).toContain('Evaluate [Formula M1] at [Formula M2].');
    expect(question('mixed').text).toContain('The picture shows a square with side [Formula M1] cm. Its area is [Formula M2]. Enter the area in square centimetres. [Image I1]');
    expect(question('mathml').text).toContain('Evaluate [Formula M1].');
  });
  it('distinguishes options that differ only by brackets, powers or the fraction bar', () => {
    const q = question('similar');
    // Chrome gives options a, b and c the same accessible text: "x + 1 x − 1".
    expect(new Set(q.fields[0]!.controls.slice(0, 3).map((c) => c.name.slice(3))).size).toBe(1);
    expect(q.fields[0]!.options).toEqual(['a. [Formula M1]', 'b. [Formula M2]', 'c. [Formula M3]', 'd. [Formula M4]']);
    expect(q.imageLabels.map((s) => s.split(' · ')[2])).toEqual(['F1, option 1 (a.)', 'F1, option 2 (b.)', 'F1, option 3 (c.)', 'F1, option 4 (d.)']);
  });
  it('waits for MathJax instead of reading a half-rendered question, and keeps TeX when MathJax is absent', () => {
    const half = structuredClone(pages.fraction!);
    const frame = half.children!.findIndex((n) => n.aid === 'MathJax-Element-1-Frame');
    half.children![frame] = { type: 'Text', name: '\\(\\frac{x+1}{x-1}\\)', aid: '', cls: '', rid: 'tex1' };
    expect(readQuestions(half)[0]!.reason).toContain('отрисовываются');
    const none = structuredClone(half);
    none.children = none.children!.map((n) => n.aid === 'MathJax-Element-2-Frame' ? { type: 'Text', name: '\\(x = 3\\)', aid: '', cls: '', rid: 'tex2' } : n);
    const q = readQuestions(none)[0]!;
    expect(q.reason).toBeUndefined();
    expect(q.images).toHaveLength(0);
    expect(q.text).toContain('\\frac{x+1}{x-1}');
  });
  it('refuses flattened formula symbols that are not inside a recognized formula', () => {
    const broken = structuredClone(pages.fraction!);
    // As if Chrome had not yet exposed MathJax's frame and math element: only the symbols are left.
    broken.children = broken.children!.flatMap((n) => n.aid === 'MathJax-Element-1-Frame' ? n.children![0]!.children! : [n]);
    expect(readQuestions(broken)[0]!.reason).toContain('только как набор символов');
    expect(question('linear').reason).toBeUndefined();
  });
  it('lets a click on a condition formula select the question, but not a click on an option formula', () => {
    const frac = question('fraction');
    expect(frac.clickTargets).toContain(frac.images[0]!.rid);
    const similar = question('similar');
    expect(similar.images.some((n) => similar.clickTargets.includes(n.rid))).toBe(false);
    expect([...walk(pages.similar!)].filter((n) => n.name === 'Which expression equals 2 when x = 3?').every((n) => similar.clickTargets.includes(n.rid))).toBe(true);
  });
});

describe('capture geometry', () => {
  it('crops exact physical pixels with no DIP rounding', () => {
    const display = { x: 0, y: 0, width: 2400, height: 1500 };
    expect(physicalCrop({ x: 417, y: 624, width: 101, height: 101 }, display, { width: 2400, height: 1500 })).toEqual({ x: 417, y: 624, width: 101, height: 101 });
    expect(physicalCrop({ x: 417, y: 608, width: 101, height: 101 }, display, { width: 2400, height: 1500 })!.height).toBe(101);
    expect(physicalCrop({ x: -60, y: 0, width: 50, height: 50 }, { x: -1920, y: 0, width: 1920, height: 1080 }, { width: 1920, height: 1080 })).toEqual({ x: 1860, y: 0, width: 50, height: 50 });
  });
  it('refuses scaled pictures and rectangles off the display', () => {
    expect(physicalCrop({ x: 0, y: 0, width: 10, height: 10 }, { x: 0, y: 0, width: 2400, height: 1500 }, { width: 1920, height: 1200 })).toBeNull();
    expect(physicalCrop({ x: 2395, y: 0, width: 10, height: 10 }, { x: 0, y: 0, width: 2400, height: 1500 }, { width: 2400, height: 1500 })).toBeNull();
  });
});

describe('picture workflow state', () => {
  function setup(key: string, capture?: (rect: unknown, source: string, round: number) => string) {
    let round = 0;
    const request = vi.fn(async (cmd: string) => {
      if (cmd === 'moodleRead') return { tree: structuredClone(pages[key]!), token: 'token' };
      if (cmd === 'moodleImage') return { rect: { x: 1, y: 2, width: 30, height: 30 } };
      return { complete: true, applied: 1 };
    });
    const captureImage = vi.fn(async (rect: unknown, source: string): Promise<Attachment> => ({ kind: 'image', source, data: capture?.(rect, source, round) ?? `data:image/png;base64,${Buffer.from(source).toString('base64')}` }));
    const ask = vi.fn(async () => ({ ok: true as const, content: reply(['3']), durationMs: 1, truncated: false, refusal: false }));
    const service = new MoodleService({ request, sessionId: 1 } as unknown as HelperClient, async () => undefined, ask, captureImage);
    return { service, request, captureImage, ask, nextRound: () => { round++; } };
  }
  it('captures each visual by kind, sends one labelled request and applies only the chosen option', async () => {
    const { service, request, ask } = setup('options');
    const page = await service.read(browser);
    await service.prepare(page.id, 'Q1');
    const imageCalls = request.mock.calls.filter(([cmd]) => cmd === 'moodleImage') as unknown as Array<[string, Record<string, unknown>]>;
    expect(imageCalls).toHaveLength(8); // before and after each of four pictures
    expect(imageCalls.every(([, a]) => a.kind === 'image' && !('verticalPercent' in a))).toBe(true);
    const answer = await service.solve(page.id, 'Q1', '');
    expect(ask).toHaveBeenCalledTimes(1);
    const parts = (ask.mock.calls[0] as unknown as [Array<{ content: MessagePart[] }>])[0][1]!.content;
    expect(parts.filter((p) => p.type === 'image_url')).toHaveLength(4);
    await service.apply(answer.id);
    const apply = request.mock.calls.find(([cmd]) => cmd === 'moodleApply') as unknown as [string, { actions: Array<{ aid: string }> }];
    expect(apply[1].actions.map((a) => a.aid)).toEqual(['q33:2_answer2']);
  });
  it('sends formula and option-area kinds to the helper', async () => {
    for (const [key, kinds] of [['mixed', ['formula', 'formula', 'image']], ['noalt', ['area', 'area']]] as const) {
      const { service, request } = setup(key);
      const page = await service.read(browser);
      await service.prepare(page.id, 'Q1');
      const calls = request.mock.calls.filter(([cmd]) => cmd === 'moodleImage') as unknown as Array<[string, { kind: string }]>;
      expect(calls.filter((_c, i) => i % 2 === 0).map(([, a]) => a.kind)).toEqual(kinds);
    }
  });
  it('blocks application when a picture changed after the answer', async () => {
    const { service, request, nextRound } = setup('options', (_r, source, round) => `data:image/png;base64,${Buffer.from(`${source}${round && source.includes('I3') ? 'x' : ''}`).toString('base64')}`);
    const page = await service.read(browser);
    await service.prepare(page.id, 'Q1');
    const answer = await service.solve(page.id, 'Q1', '');
    nextRound();
    await expect(service.apply(answer.id)).rejects.toThrow('изменилось');
    expect(request.mock.calls.some(([cmd]) => cmd === 'moodleApply')).toBe(false);
  });
  it('takes a picture again once if the page moved during the capture, and refuses a second move', async () => {
    for (const [moves, ok] of [[1, true], [2, false]] as const) {
      const { service, request } = setup('number');
      let calls = 0;
      request.mockImplementation(async (cmd: string) => {
        if (cmd === 'moodleRead') return { tree: structuredClone(pages.number!), token: 'token' };
        calls++;
        // Calls 1-2 are the first attempt, 3-4 the second: the "after" rectangle differs while moves remain.
        const moved = calls === 2 || moves === 2 && calls === 4;
        return { rect: { x: 1, y: moved ? 40 : 2, width: 30, height: 30 } };
      });
      const page = await service.read(browser);
      if (ok) await expect(service.prepare(page.id, 'Q1')).resolves.toMatchObject({ imageCount: 1 });
      else await expect(service.prepare(page.id, 'Q1')).rejects.toThrow('Image I1: переместилось во время снимка');
    }
  });
  it('names the visual and the reason when a capture fails, and keeps nothing to apply', async () => {
    const { service, request, ask } = setup('similar');
    request.mockImplementation(async (cmd: string) => {
      if (cmd === 'moodleRead') return { tree: structuredClone(pages.similar!), token: 'token' };
      throw new HelperError('image_not_visible', 'The whole image must fit in the browser viewport');
    });
    const page = await service.read(browser);
    await expect(service.prepare(page.id, 'Q1')).rejects.toThrow(/^Formula M1: не помещается.*\(image_not_visible\)$/);
    await expect(service.solve(page.id, 'Q1', '')).rejects.toThrow('Сначала подготовьте');
    expect(ask).not.toHaveBeenCalled();
  });
  it('a provider error or a cancellation leaves no applicable answer', async () => {
    const { service, ask } = setup('options');
    const page = await service.read(browser);
    await service.prepare(page.id, 'Q1');
    ask.mockResolvedValueOnce({ ok: false, error: { message: 'mock failure' } } as never);
    await expect(service.solve(page.id, 'Q1', '')).rejects.toThrow('mock failure');
    let release: (v: unknown) => void = () => undefined;
    ask.mockImplementationOnce(() => new Promise((r) => { release = r; }) as never);
    await service.prepare(page.id, 'Q1');
    const pending = service.solve(page.id, 'Q1', '');
    await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
    service.cancel();
    release({ ok: true, content: reply(['3']), durationMs: 1, truncated: false, refusal: false });
    await expect(pending).rejects.toThrow('отменён');
    await expect(service.apply('00000000-0000-4000-8000-000000000000')).rejects.toThrow('устарел');
  });
  it('click mode reports an unbindable picture without preparing or asking', async () => {
    vi.useFakeTimers();
    const request = vi.fn().mockResolvedValueOnce({}).mockResolvedValueOnce({ sequence: 1, click: { window: browser, sequence: 1, hits: ['q'], ageMs: 1 } }).mockResolvedValue({ sequence: 1 });
    const reason = 'Не удалось однозначно связать изображение или формулу с вариантом ответа: используйте снимок области';
    const service = { active: false, cancel: vi.fn(), releaseClick: vi.fn(), read: vi.fn().mockResolvedValue({ id: 'page', selected: 'Q1', questions: [{ id: 'Q1', imageCount: 2, reason }] }), prepare: vi.fn(), solve: vi.fn(), apply: vi.fn() };
    const emit = vi.fn(), hide = vi.fn();
    const mode = new ClickMode({ request, idle: true, sessionId: 1 } as unknown as HelperClient, service as unknown as MoodleService, emit, hide, () => false);
    try {
      await mode.configure(true, true); await vi.advanceTimersByTimeAsync(450);
      expect(emit).toHaveBeenCalledWith({ type: 'moodle-status', message: reason });
      expect(service.prepare).not.toHaveBeenCalled(); expect(service.solve).not.toHaveBeenCalled();
    } finally { mode.stop(); vi.useRealTimers(); }
  });
});
