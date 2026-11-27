import { describe, expect, it } from 'vitest';
import { classifyHttpError, parseChatResponse, parseRetryAfter } from '../../src/shared/classifyError';

const body = (error: Record<string, unknown>) => JSON.stringify({ error });

describe('classifyHttpError', () => {
  it('401 и 403 — ошибка доступа с переходом в настройки', () => {
    const e401 = classifyHttpError(401, body({ message: 'Incorrect API key provided' }), null, 'm');
    expect(e401).toMatchObject({ category: 'auth', status: 401, openOptions: true, retryable: false });
    expect(e401.message).toContain('Incorrect API key provided');
    expect(classifyHttpError(403, '', null, 'm').category).toBe('auth');
  });

  it('429 с Retry-After', () => {
    const e = classifyHttpError(429, body({ message: 'Rate limit' }), '20', 'm');
    expect(e).toMatchObject({ category: 'rate_limit', retryAfterSec: 20, retryable: true });
    expect(e.message).toContain('20 с');
  });

  it('429 insufficient_quota — квота, без повтора', () => {
    const e = classifyHttpError(429, body({ code: 'insufficient_quota', message: 'You exceeded your quota' }), null, 'm');
    expect(e).toMatchObject({ category: 'rate_limit', retryable: false });
    expect(e.message).toContain('Квота');
  });

  it('ошибка модели — только когда её называет провайдер', () => {
    expect(classifyHttpError(404, body({ code: 'model_not_found', message: 'no' }), null, 'gpt-x')).toMatchObject({ category: 'model' });
    expect(classifyHttpError(400, body({ param: 'model', message: 'bad' }), null, 'gpt-x').message).toContain('gpt-x');
    expect(classifyHttpError(400, body({ code: 'context_length_exceeded' }), null, 'm').message).toContain('Контекст слишком длинный');
    expect(classifyHttpError(404, '<html>Not found</html>', null, 'm')).toMatchObject({ category: 'provider', openOptions: true });
    expect(classifyHttpError(400, body({ message: 'Bad request' }), null, 'm').category).toBe('provider');
  });

  it('5xx — ошибка провайдера, повтор разрешён', () => {
    expect(classifyHttpError(502, 'Bad gateway', null, 'm')).toMatchObject({ category: 'provider', status: 502, retryable: true });
  });

  it('длинное сообщение провайдера обрезается', () => {
    const e = classifyHttpError(500, body({ message: 'a'.repeat(1000) }), null, 'm');
    expect(e.message.length).toBeLessThan(400);
  });
});

describe('parseRetryAfter', () => {
  it('секунды и HTTP-дата', () => {
    expect(parseRetryAfter('5')).toBe(5);
    expect(parseRetryAfter(new Date(10_000 + 30_000).toUTCString(), 10_000)).toBe(30);
    expect(parseRetryAfter('soon')).toBeUndefined();
    expect(parseRetryAfter(null)).toBeUndefined();
  });
});

describe('parseChatResponse', () => {
  const ok = (message: unknown, finish = 'stop') => JSON.stringify({ choices: [{ message, finish_reason: finish }] });

  it('строковый content', () => {
    expect(parseChatResponse(ok({ role: 'assistant', content: 'Привет' }))).toEqual({ ok: true, content: 'Привет', truncated: false, refusal: false });
  });

  it('content из текстовых частей и отметка обрезки', () => {
    const r = parseChatResponse(ok({ content: [{ type: 'text', text: 'A' }, { type: 'text', text: 'B' }] }, 'length'));
    expect(r).toEqual({ ok: true, content: 'AB', truncated: true, refusal: false });
  });

  it('отказ модели показывается как ответ', () => {
    expect(parseChatResponse(ok({ content: null, refusal: 'Не могу' }))).toMatchObject({ ok: true, content: 'Не могу', refusal: true });
  });

  it.each([
    ['<html></html>', 'не JSON'],
    ['{"object":"list"}', 'нет choices'],
    ['{"choices":[{}]}', 'нет message'],
    ['{"choices":[{"message":{"content":42}}]}', 'content не строка'],
  ])('неожиданный формат: %s', (input, detail) => {
    const r = parseChatResponse(input);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.category).toBe('bad_response');
      expect(r.error.message).toContain(detail);
    }
  });

  it('пустой ответ из-за лимита длины — по данным провайдера', () => {
    const r = parseChatResponse(ok({ content: '' }, 'length'));
    expect(r.ok === false && r.error.category).toBe('model');
  });

  it('tells an empty reply from a content filter stop', () => {
    const empty = parseChatResponse(ok({ content: '' }));
    expect(empty.ok === false && empty.error).toMatchObject({ category: 'bad_response', message: 'Модель вернула пустой ответ' });
    const filtered = parseChatResponse(ok({ content: '' }, 'content_filter'));
    expect(filtered.ok === false && filtered.error.message).toContain('content_filter');
    // Text before a filter stop is kept but marked as a refusal, so it is never applied to the page.
    expect(parseChatResponse(ok({ content: '{"answer":' }, 'content_filter'))).toMatchObject({ ok: true, refusal: true });
  });
});
