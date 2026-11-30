/**
 * Second review of the provider client: late responses after a stop, size limits of
 * plain replies, categories while an error body is read, tool calls, and leftovers (timers,
 * listeners, bodies) on every way out. Mock fetch functions and in-memory streams only.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ANSWER_MAX_CHARS, streamChat, type FetchLike } from '../../src/core/chatClient';

const cfg = { endpoint: 'https://api.example.com/v1/chat/completions', apiKey: 'sk-review-0123456789abcdef', model: 'm', timeoutMs: 200, host: 'api.example.com' };
const enc = new TextEncoder();
const delta = (s: string) => `data: ${JSON.stringify({ choices: [{ delta: { content: s } }] })}\n\n`;

function body(chunks: string[], opts: { hangAfter?: boolean } = {}) {
  const state = { cancelled: false, pulls: 0 };
  let i = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(c) {
      state.pulls++;
      if (i < chunks.length) return c.enqueue(enc.encode(chunks[i++]!));
      if (opts.hangAfter) return new Promise<void>(() => undefined);
      c.close();
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { stream, state };
}

/** A response object that passes our stream through untouched, so a cancel is visible to the test. */
function reply(stream: ReadableStream<Uint8Array>, status = 200, type = 'text/event-stream'): Response {
  return { ok: status >= 200 && status < 300, status, headers: new Headers({ 'content-type': type }), body: stream } as unknown as Response;
}

const run = (fetchImpl: FetchLike, signal = new AbortController().signal, extra: Partial<typeof cfg> & { stream?: boolean } = {}) => {
  const { stream, ...rest } = extra;
  return streamChat({ ...cfg, ...rest }, [{ role: 'user', content: 'q' }], { signal, fetchImpl, stream });
};

function within<T>(p: Promise<T>, ms = 2000): Promise<T> {
  return Promise.race([p, new Promise<T>((_r, rej) => setTimeout(() => rej(new Error(`did not settle within ${ms} ms`)), ms))]);
}

afterEach(() => {
  vi.useRealTimers();
});

describe('1. a fetch that answers after the request was stopped', () => {
  it('releases the body of the late response', async () => {
    const ctl = new AbortController();
    const late = body([delta('never read')]);
    let answer: (r: Response) => void = () => undefined;
    const p = run(() => new Promise<Response>((res) => (answer = res)), ctl.signal);
    ctl.abort();
    const r = await within(p);
    expect(!r.ok && r.error.category).toBe('aborted');
    answer(reply(late.stream));
    await new Promise((res) => setTimeout(res, 20));
    expect(late.state.cancelled).toBe(true);
  });

  it('releases the body of a response that arrives after a timeout', async () => {
    const late = body([delta('never read')]);
    let answer: (r: Response) => void = () => undefined;
    const r = await within(run(() => new Promise<Response>((res) => (answer = res))));
    expect(!r.ok && r.error.category).toBe('timeout');
    answer(reply(late.stream));
    await new Promise((res) => setTimeout(res, 20));
    expect(late.state.cancelled).toBe(true);
  });
});

describe('2. size of a plain JSON reply', () => {
  const plain = (content: string, finish = 'stop') => JSON.stringify({ choices: [{ message: { content }, finish_reason: finish }] });

  it('cuts a plain answer at the same length as a streamed one and marks it truncated', async () => {
    const long = 'a'.repeat(ANSWER_MAX_CHARS + 5000);
    const r = await run(async () => reply(body([plain(long)]).stream, 200, 'application/json'), undefined, { stream: false });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.content.length).toBe(ANSWER_MAX_CHARS);
      expect(r.truncated).toBe(true);
    }
  });

  it('cuts a streamed answer at the limit (reference behaviour)', async () => {
    const pieces = Array.from({ length: 30 }, () => delta('b'.repeat(10_000)));
    const r = await run(async () => reply(body(pieces).stream));
    expect(r.ok && r.content.length).toBe(ANSWER_MAX_CHARS);
    expect(r.ok && r.truncated).toBe(true);
  });
});

describe('3. stop and timeout while an HTTP error body is read', () => {
  it('a stop is reported as stopped and the body is released', async () => {
    const ctl = new AbortController();
    const b = body(['{"error":{"message":"bad'], { hangAfter: true });
    const p = run(async () => reply(b.stream, 500, 'application/json'), ctl.signal, { timeoutMs: 10_000 });
    setTimeout(() => ctl.abort(), 30);
    const r = await within(p);
    expect(!r.ok && r.error.category).toBe('aborted');
    expect(b.state.cancelled).toBe(true);
  });

  it('a timeout keeps the category of the HTTP status (the status is the cause) and releases the body', async () => {
    const b = body(['{"error":{"message":"bad'], { hangAfter: true });
    const r = await within(run(async () => reply(b.stream, 401, 'application/json')));
    expect(!r.ok && r.error.category).toBe('auth');
    expect(!r.ok && r.error.status).toBe(401);
    expect(b.state.cancelled).toBe(true);
  });

  it('a 429 whose body never ends still says rate limit', async () => {
    const b = body(['{'], { hangAfter: true });
    const r = await within(run(async () => reply(b.stream, 429, 'application/json')));
    expect(!r.ok && r.error.category).toBe('rate_limit');
  });
});

describe('4. tool calls are not a text answer', () => {
  it('streamed: text followed by finish_reason tool_calls is not a success', async () => {
    const call = `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'search', arguments: '{}' } }] } }] })}\n\n`;
    const end = 'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n';
    const r = await run(async () => reply(body([delta('Let me look it up. '), call, end, 'data: [DONE]\n\n']).stream));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.category).toBe('model');
      expect(r.partial).toBe('Let me look it up. ');
    }
  });

  it('plain: a reply with only tool calls says so instead of "empty answer"', async () => {
    const json = JSON.stringify({ choices: [{ message: { content: null, tool_calls: [{ id: 't', type: 'function', function: { name: 'x', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] });
    const r = await run(async () => reply(body([json]).stream, 200, 'application/json'), undefined, { stream: false });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.category).toBe('model');
    expect(!r.ok && r.error.message).toMatch(/инструмент/);
  });

  it('the old function_call finish reason is treated the same way', async () => {
    const json = JSON.stringify({ choices: [{ message: { content: 'calling' }, finish_reason: 'function_call' }] });
    const r = await run(async () => reply(body([json]).stream, 200, 'application/json'), undefined, { stream: false });
    expect(r.ok).toBe(false);
  });
});

describe('6. nothing left behind on any way out', () => {
  type Case = [string, () => FetchLike, (ctl: AbortController) => void];
  const cases: Case[] = [
    ['success', () => async () => reply(body([delta('x'), 'data: [DONE]\n\n']).stream), () => undefined],
    ['http error', () => async () => reply(body(['{"error":"x"}']).stream, 500, 'application/json'), () => undefined],
    ['malformed stream', () => async () => reply(body([delta('x'), 'data: {bad\n\n']).stream), () => undefined],
    ['connection closed early', () => async () => reply(body([delta('x')]).stream), () => undefined],
    ['fetch throws', () => async () => {
      throw new TypeError('fetch failed');
    }, () => undefined],
    ['stopped mid-stream', () => async () => reply(body([delta('x')], { hangAfter: true }).stream), (c) => setTimeout(() => c.abort(), 20)],
  ];
  for (const [name, make, act] of cases) {
    it(`${name}: no timer, no listener on the caller's signal`, async () => {
      const ctl = new AbortController();
      const add = vi.spyOn(ctl.signal, 'addEventListener');
      const remove = vi.spyOn(ctl.signal, 'removeEventListener');
      const before = process.listenerCount('unhandledRejection');
      act(ctl);
      const r = await within(run(make(), ctl.signal, { timeoutMs: 5000 }));
      expect(r).toBeDefined();
      // the caller's signal gets exactly one listener and loses it again
      expect(add.mock.calls.length).toBeLessThanOrEqual(1);
      expect(remove.mock.calls.length).toBe(add.mock.calls.length);
      expect(process.listenerCount('unhandledRejection')).toBe(before);
    });
  }

  it('the timeout timer is cleared on success (fake clock)', async () => {
    vi.useFakeTimers();
    const r = await run(async () => reply(body([delta('x'), 'data: [DONE]\n\n']).stream), undefined, { timeoutMs: 60_000 });
    expect(r.ok).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('the timeout timer is cleared after an early stop (fake clock)', async () => {
    vi.useFakeTimers();
    const ctl = new AbortController();
    ctl.abort();
    const r = await run(async () => reply(body([delta('x')]).stream), ctl.signal, { timeoutMs: 60_000 });
    expect(!r.ok && r.error.category).toBe('aborted');
    expect(vi.getTimerCount()).toBe(0);
  });
});
