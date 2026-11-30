/**
 * Reliability of the provider client and the SSE parser: cancellation at every stage, broken and hostile streams,
 * size limits, resource release and key masking. Only mock fetch functions and in-memory streams are used.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SseParser } from '../../src/core/sse';
import { listModels, streamChat, type FetchLike } from '../../src/core/chatClient';

const KEY = 'sk-test-reliability-0123456789';
const cfg = { endpoint: 'https://api.example.com/v1/chat/completions', apiKey: KEY, model: 'm', timeoutMs: 300, host: 'api.example.com' };
const enc = new TextEncoder();
const delta = (s: string) => `data: ${JSON.stringify({ choices: [{ delta: { content: s } }] })}\n\n`;
const stop = 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n';
const DONE = 'data: [DONE]\n\n';

/** A body made of byte chunks; records whether it was cancelled. */
function body(chunks: Array<string | Uint8Array>, opts: { hangAfter?: boolean; ignoreCancel?: boolean } = {}) {
  const state = { cancelled: false };
  let i = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(c) {
      if (i < chunks.length) {
        const ch = chunks[i++]!;
        c.enqueue(typeof ch === 'string' ? enc.encode(ch) : ch);
        return;
      }
      if (opts.hangAfter) return new Promise<void>(() => undefined);
      c.close();
    },
    cancel() {
      state.cancelled = true;
      if (opts.ignoreCancel) return new Promise<void>(() => undefined);
    },
  });
  return { stream, state };
}

/**
 * A response that hands our stream to the client as it is. (A real Response in Node wraps the stream, and a cancel
 * would not reach the test's stream, so the test could not see whether the client released the body.)
 */
function reply(stream: ReadableStream<Uint8Array>, status = 200, type = 'text/event-stream'): Response {
  return { ok: status >= 200 && status < 300, status, headers: new Headers({ 'content-type': type }), body: stream } as unknown as Response;
}
const sse = (stream: ReadableStream<Uint8Array>, status = 200, type = 'text/event-stream') => reply(stream, status, type);

const run = (fetchImpl: FetchLike, signal = new AbortController().signal, extra: Partial<typeof cfg> = {}, onText?: (t: string) => void) =>
  streamChat({ ...cfg, ...extra }, [{ role: 'user', content: 'q' }], { signal, fetchImpl, onText });

/** Fails the test instead of hanging when a promise never settles. */
function within<T>(p: Promise<T>, ms = 2000): Promise<T> {
  return Promise.race([p, new Promise<T>((_r, rej) => setTimeout(() => rej(new Error(`did not settle within ${ms} ms`)), ms))]);
}

afterEach(() => {
  vi.useRealTimers();
});

describe('SSE parser: chunk borders and line ends', () => {
  const text = `data: a\r\n\r\ndata: b1\r\ndata: b2\r\n\r\n: keep-alive\n\nevent: x\nid: 1\nretry: 5\ndata: c\r\rdata: [DONE]\n\n`;

  it('gives the same events for every split of the input', () => {
    const whole = new SseParser().push(text);
    expect(whole).toEqual(['a', 'b1\nb2', 'c', '[DONE]']);
    for (let cut = 1; cut < text.length; cut++) {
      const p = new SseParser();
      expect([...p.push(text.slice(0, cut)), ...p.push(text.slice(cut))], `cut at ${cut}`).toEqual(whole);
    }
  });

  it('handles several events in one chunk and an event without a final blank line', () => {
    const p = new SseParser();
    expect(p.push('data: 1\n\ndata: 2\n\ndata: 3')).toEqual(['1', '2']);
    expect(p.flush()).toEqual(['3']);
  });

  it('treats a bare "data" line as an empty data line', () => {
    expect(new SseParser().push('data\ndata: x\n\n')).toEqual(['\nx']);
  });

  it('refuses a line or an event that grows past the limit instead of keeping it in memory', () => {
    const p = new SseParser(1000);
    expect(() => p.push(`data: ${'x'.repeat(2000)}`)).toThrow(/too large/);
    const q = new SseParser(1000);
    expect(() => {
      for (let i = 0; i < 50; i++) q.push(`data: ${'y'.repeat(40)}\n`);
    }).toThrow(/too large/);
  });

  it('parses a long line in linear time (no rescanning of the whole buffer per chunk)', () => {
    const p = new SseParser();
    const t0 = Date.now();
    for (let i = 0; i < 4000; i++) p.push('z'.repeat(200));
    p.push('\n\n');
    expect(Date.now() - t0).toBeLessThan(1500);
  });
});

describe('streamChat: stream content', () => {
  it('keeps multi-byte characters split between network chunks', async () => {
    const bytes = enc.encode(delta('Привет, 世界 🌍') + stop + DONE);
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < bytes.length; i += 3) chunks.push(bytes.slice(i, i + 3));
    const r = await run(async () => sse(body(chunks).stream));
    expect(r).toMatchObject({ ok: true, content: 'Привет, 世界 🌍' });
  });

  it('does not report success when the connection closes before [DONE] or a finish reason', async () => {
    const texts: string[] = [];
    const r = await run(async () => sse(body([delta('Half of '), delta('the answer')]).stream), undefined, {}, (t) => texts.push(t));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.category).toBe('network');
      expect(r.partial).toBe('Half of the answer');
    }
    expect(texts.at(-1)).toBe('Half of the answer');
  });

  it('accepts a stream that ends with a finish reason but without [DONE]', async () => {
    const r = await run(async () => sse(body([delta('ok'), stop]).stream));
    expect(r).toMatchObject({ ok: true, content: 'ok' });
  });

  it('ignores anything after [DONE]', async () => {
    const r = await run(async () => sse(body([delta('done'), DONE, 'data: {broken\n\n']).stream));
    expect(r).toMatchObject({ ok: true, content: 'done' });
  });

  it('reports malformed JSON in the stream and keeps the text received so far', async () => {
    const r = await run(async () => sse(body([delta('kept '), 'data: {"choices": [\n\n']).stream));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.category).toBe('bad_response');
      expect(r.partial).toBe('kept ');
    }
  });

  it('stops a stream whose single event never ends, without waiting for the whole body', async () => {
    const huge = Array.from({ length: 40 }, () => `${'x'.repeat(64 * 1024)}`);
    const b = body(['data: "', ...huge]);
    const r = await within(run(async () => sse(b.stream)));
    expect(!r.ok && r.error.category).toBe('bad_response');
    expect(b.state.cancelled).toBe(true);
  });

  it('reads an SSE body sent with a wrong content type', async () => {
    const r = await run(async () => sse(body([delta('plain '), delta('label'), stop, DONE]).stream, 200, 'text/plain'));
    expect(r).toMatchObject({ ok: true, content: 'plain label' });
  });

  it('never reports an empty answer as success', async () => {
    const r = await run(async () => sse(body([stop, DONE]).stream));
    expect(r.ok).toBe(false);
  });
});

describe('streamChat: cancellation and timeouts', () => {
  it('stops before the headers arrive, even if fetch ignores the signal', async () => {
    const ctl = new AbortController();
    const p = run(() => new Promise<Response>(() => undefined), ctl.signal);
    setTimeout(() => ctl.abort(), 20);
    const r = await within(p);
    expect(!r.ok && r.error.category).toBe('aborted');
  });

  it('times out before the headers arrive, even if fetch ignores the signal', async () => {
    const r = await within(run(() => new Promise<Response>(() => undefined)));
    expect(!r.ok && r.error.category).toBe('timeout');
  });

  it('stops during the stream even if the body ignores the signal, keeps the text and releases the body', async () => {
    const ctl = new AbortController();
    const b = body([delta('part ')], { hangAfter: true });
    const r = await within(run(async () => sse(b.stream), ctl.signal, { timeoutMs: 10_000 }, () => setTimeout(() => ctl.abort(), 10)));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.category).toBe('aborted');
      expect(r.partial).toBe('part ');
    }
    expect(b.state.cancelled).toBe(true);
  });

  it('times out when a stream goes silent and keeps the partial text', async () => {
    const b = body([delta('slow ')], { hangAfter: true });
    const r = await within(run(async () => sse(b.stream)));
    expect(!r.ok && r.error.category).toBe('timeout');
    expect(!r.ok && r.partial).toBe('slow ');
    expect(b.state.cancelled).toBe(true);
  });

  it('stops while a plain JSON reply is being read', async () => {
    const ctl = new AbortController();
    const b = body(['{"choices":'], { hangAfter: true });
    const p = run(async () => reply(b.stream, 200, 'application/json'), ctl.signal, { timeoutMs: 10_000 });
    setTimeout(() => ctl.abort(), 30);
    const r = await within(p);
    expect(!r.ok && r.error.category).toBe('aborted');
    expect(b.state.cancelled).toBe(true);
  });

  it('does not wait for a body whose cancel never finishes', async () => {
    const b = body([delta('x'), stop, DONE], { ignoreCancel: true });
    const r = await within(run(async () => sse(b.stream)));
    expect(r.ok).toBe(true);
  });

  it('reports a stop, not the HTTP error, when the user stops while an error body is read', async () => {
    const ctl = new AbortController();
    const b = body(['{"error":'], { hangAfter: true });
    const p = run(async () => reply(b.stream, 500, 'application/json'), ctl.signal, { timeoutMs: 10_000 });
    setTimeout(() => ctl.abort(), 30);
    const r = await within(p);
    expect(!r.ok && r.error.category).toBe('aborted');
  });

  it('leaves no timer and no listener behind after any outcome', async () => {
    vi.useFakeTimers();
    const ctl = new AbortController();
    const add = vi.spyOn(ctl.signal, 'addEventListener');
    const remove = vi.spyOn(ctl.signal, 'removeEventListener');
    const r = await run(async () => sse(body([delta('a'), stop, DONE]).stream), ctl.signal);
    expect(r.ok).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(remove.mock.calls.length).toBeGreaterThanOrEqual(add.mock.calls.length);
  });

  it('causes no unhandled rejection when an abandoned fetch fails later', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);
    try {
      const ctl = new AbortController();
      let rejectLater: (e: Error) => void = () => undefined;
      const p = run(() => new Promise<Response>((_r, rej) => (rejectLater = rej)), ctl.signal);
      ctl.abort();
      await within(p);
      rejectLater(new Error('late failure'));
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});

describe('streamChat: errors and masking', () => {
  it('masks the key in a provider error even when the key sits where the message is shortened', async () => {
    const message = `${'x'.repeat(285)} key ${KEY} more text`;
    const r = await run(async () => new Response(JSON.stringify({ error: { message } }), { status: 400 }));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.message).not.toContain(KEY.slice(0, 8));
    }
  });

  it('masks the key in an error event inside the stream', async () => {
    const ev = `data: ${JSON.stringify({ error: { message: `${'y'.repeat(290)}${KEY}` } })}\n\n`;
    const r = await run(async () => sse(body([delta('a'), ev]).stream));
    expect(!r.ok && r.error.message).not.toContain(KEY.slice(0, 8));
  });

  it('bounds the error body it reads and releases it', async () => {
    const b = body(Array.from({ length: 100 }, () => 'e'.repeat(4096)));
    const r = await within(run(async () => reply(b.stream, 502, 'text/html')));
    expect(!r.ok && r.error.status).toBe(502);
    expect(b.state.cancelled).toBe(true);
  });

  it('refuses a plain reply larger than the limit and releases it', async () => {
    const big = new Uint8Array(1024 * 1024);
    const b = body(Array.from({ length: 10 }, () => big));
    const r = await within(run(async () => reply(b.stream, 200, 'application/json')), 5000);
    expect(!r.ok && r.error.message).toContain('слишком большой');
    expect(b.state.cancelled).toBe(true);
  });
});

describe('listModels', () => {
  it('gives up when the list never arrives, even if fetch ignores the signal', async () => {
    const r = await within(listModels('https://x/v1', KEY, () => new Promise<Response>(() => undefined), 100));
    expect(r.ok).toBe(false);
  });
  it('does not leak the key through model ids', async () => {
    const r = await listModels('https://x/v1', KEY, async () => new Response(JSON.stringify({ data: [{ id: `id-${KEY}` }, { id: 'ok' }] })));
    expect(r).toEqual({ ok: true, models: ['ok'] });
  });
});
