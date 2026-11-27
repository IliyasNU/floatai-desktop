import { afterEach, describe, expect, it, vi } from 'vitest';
import { chatCompletion, type AdapterConfig } from '../../src/background/adapter';

const cfg: AdapterConfig = {
  endpoint: 'https://api.example.com/v1/chat/completions',
  apiKey: 'sk-test-1234567890',
  model: 'test-model',
  timeoutMs: 60_000,
  host: 'api.example.com',
};
const messages = [
  { role: 'system' as const, content: 'S' },
  { role: 'user' as const, content: 'Q' },
];
const okBody = JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Ответ' }, finish_reason: 'stop' }] });

function mockFetch(respond: () => Response | Promise<Response>) {
  return vi.fn<typeof fetch>(async () => respond());
}

afterEach(() => {
  vi.useRealTimers();
});

describe('chatCompletion', () => {
  it('отправляет ровно один POST с минимальным телом и без cookies', async () => {
    const f = mockFetch(() => new Response(okBody, { status: 200 }));
    const r = await chatCompletion(cfg, messages, new AbortController().signal, f);
    expect(r).toMatchObject({ ok: true, content: 'Ответ', truncated: false });
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0] ?? [];
    expect(url).toBe(cfg.endpoint);
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ Authorization: 'Bearer sk-test-1234567890', 'Content-Type': 'application/json' });
    expect(JSON.parse(String(init?.body))).toEqual({ model: 'test-model', messages });
    expect(init).toMatchObject({ credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store' });
  });

  it('401: ключ из текста ошибки провайдера маскируется', async () => {
    const f = mockFetch(() => new Response(JSON.stringify({ error: { message: 'Incorrect API key provided: sk-test-1234567890' } }), { status: 401 }));
    const r = await chatCompletion(cfg, messages, new AbortController().signal, f);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.category).toBe('auth');
      expect(r.error.message).not.toContain('sk-test-1234567890');
      expect(r.error.message).toContain('•••');
    }
  });

  it('a model that echoes the key gets the key masked in its reply', async () => {
    const echo = JSON.stringify({ choices: [{ message: { content: '{"answer":null,"reason":"key sk-test-1234567890"}' }, finish_reason: 'stop' }] });
    const r = await chatCompletion(cfg, messages, new AbortController().signal, mockFetch(() => new Response(echo, { status: 200 })));
    expect(r.ok && r.content).toBe('{"answer":null,"reason":"key •••"}');
  });

  it('429 передаёт Retry-After', async () => {
    const f = mockFetch(() => new Response('{}', { status: 429, headers: { 'Retry-After': '7' } }));
    const r = await chatCompletion(cfg, messages, new AbortController().signal, f);
    expect(r.ok === false && r.error).toMatchObject({ category: 'rate_limit', retryAfterSec: 7 });
  });

  it('HTML вместо JSON — неожиданный формат', async () => {
    const f = mockFetch(() => new Response('<!doctype html><title>Hi</title>', { status: 200 }));
    const r = await chatCompletion(cfg, messages, new AbortController().signal, f);
    expect(r.ok === false && r.error.category).toBe('bad_response');
  });

  it('сетевая ошибка (в том числе запрещённое перенаправление)', async () => {
    const f = vi.fn<typeof fetch>(async () => {
      throw new TypeError('Failed to fetch');
    });
    const r = await chatCompletion(cfg, messages, new AbortController().signal, f);
    expect(r.ok === false && r.error).toMatchObject({ category: 'network', retryable: true });
    expect(f).toHaveBeenCalledTimes(1); // без повторов
  });

  it('таймаут: ожидание прекращается, повтора нет', async () => {
    vi.useFakeTimers();
    const f = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        }),
    );
    const pending = chatCompletion({ ...cfg, timeoutMs: 10_000 }, messages, new AbortController().signal, f);
    await vi.advanceTimersByTimeAsync(10_000);
    const r = await pending;
    expect(r.ok === false && r.error.category).toBe('timeout');
    expect(r.ok === false && r.error.message).toContain('10 с');
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('«Стоп» пользователя', async () => {
    const ctl = new AbortController();
    const f = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        }),
    );
    const pending = chatCompletion(cfg, messages, ctl.signal, f);
    ctl.abort('stop');
    const r = await pending;
    expect(r.ok === false && r.error.category).toBe('aborted');
  });

  it('слишком большой ответ отклоняется', async () => {
    const f = mockFetch(() => new Response('x'.repeat(3 * 1024 * 1024), { status: 200 }));
    const r = await chatCompletion(cfg, messages, new AbortController().signal, f);
    expect(r.ok === false && r.error.category).toBe('bad_response');
  });
});
