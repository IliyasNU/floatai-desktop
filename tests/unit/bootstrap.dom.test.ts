// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOAD_CORE_MESSAGE } from '../../src/content/globals';
import type { PlainClickOptions } from '../../src/content/questionClick';

/**
 * The bootstrap reuses PlainClickWatcher, whose filtering of double clicks, drags and interactive targets the browser
 * tests check with real trusted clicks (jsdom cannot make a trusted event). Here the watcher is replaced to check what
 * the bootstrap adds: which elements count, the single request for the engine, and the state it leaves for it.
 */
const watchers: { opts: PlainClickOptions; started: boolean }[] = [];
vi.mock('../../src/content/questionClick', () => ({
  PlainClickWatcher: class {
    entry: { opts: PlainClickOptions; started: boolean };
    constructor(opts: PlainClickOptions) {
      this.entry = { opts, started: false };
      watchers.push(this.entry);
    }
    start(): void { this.entry.started = true; }
    stop(): void { this.entry.started = false; }
  },
}));

const sendMessage = vi.fn(async () => ({ ok: true }));
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  vi.resetModules();
  watchers.length = 0;
  sendMessage.mockClear();
  (globalThis as unknown as { chrome: unknown }).chrome = { runtime: { sendMessage } };
  document.body.innerHTML = `<div class="que shortanswer"><div class="qtext"><p id="q">Capital of France?</p></div>
    <input type="text" id="a"></div><p id="other">Not a question</p>
    <div class="que match"><table class="answer"><tr><td class="text"><p id="row">Row</p></td></tr></table></div>`;
});

afterEach(() => {
  globalThis.__floatAIBoot?.dispose();
  globalThis.__floatAI = undefined;
  globalThis.__floatAIPendingClick = undefined;
  globalThis.__floatAIResume = undefined;
});

const el = (id: string): Element => document.getElementById(id)!;

describe('the click-mode bootstrap', () => {
  it('counts clicks on question text, including Cloze passages and matching rows added later', async () => {
    await import('../../src/content/bootstrap');
    const [w] = watchers;
    expect(w?.started).toBe(true);
    expect(w?.opts.accepts(el('q'))).toBe(true);
    expect(w?.opts.accepts(el('row'))).toBe(true);
    expect(w?.opts.accepts(el('other'))).toBe(false);
    expect(w?.opts.accepts(el('a'))).toBe(false);
    document.body.insertAdjacentHTML('beforeend', '<div class="que multianswer"><div class="formulation"><p id="late">Later Cloze</p></div></div>');
    expect(w?.opts.accepts(el('late'))).toBe(true);
  });

  it('keeps the first click and asks for the engine once, with the window to stay hidden', async () => {
    await import('../../src/content/bootstrap');
    const [w] = watchers;
    w!.opts.onClick(el('q'), location.href);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith({ type: LOAD_CORE_MESSAGE });
    expect(globalThis.__floatAIPendingClick).toMatchObject({ target: el('q'), url: location.href });
    expect(globalThis.__floatAIResume).toBe(true);
    w!.opts.onClick(el('row'), location.href);
    await flush();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(globalThis.__floatAIPendingClick?.target).toBe(el('row'));
  });

  it('asks again after the worker refused, and forgets the refused click', async () => {
    sendMessage.mockResolvedValueOnce({ ok: false });
    await import('../../src/content/bootstrap');
    watchers[0]!.opts.onClick(el('q'), location.href);
    await flush();
    expect(globalThis.__floatAIPendingClick).toBeUndefined();
    watchers[0]!.opts.onClick(el('q'), location.href);
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });

  it('does nothing where the engine runs, and stops listening when the engine takes over', async () => {
    globalThis.__floatAI = { toggle: () => undefined, highlightChoice: () => undefined };
    await import('../../src/content/bootstrap');
    expect(watchers).toHaveLength(0);
    expect(globalThis.__floatAIBoot).toBeUndefined();
    globalThis.__floatAI = undefined;
    vi.resetModules();
    await import('../../src/content/bootstrap');
    globalThis.__floatAIBoot!.dispose();
    expect(watchers[0]?.started).toBe(false);
    expect(globalThis.__floatAIBoot).toBeUndefined();
  });
});
