import { describe, expect, it } from 'vitest';
import { normalizeBaseUrl } from '../../src/shared/baseUrl';

describe('normalizeBaseUrl', () => {
  it('нормализует обычный адрес OpenAI', () => {
    const r = normalizeBaseUrl(' https://api.openai.com/v1/ ');
    expect(r).toEqual({
      ok: true,
      baseUrl: 'https://api.openai.com/v1',
      origin: 'https://api.openai.com',
      host: 'api.openai.com',
      endpoint: 'https://api.openai.com/v1/chat/completions',
      permissionPattern: 'https://api.openai.com/*',
    });
  });

  it('срезает вставленный полный путь /chat/completions', () => {
    const r = normalizeBaseUrl('https://openrouter.ai/api/v1/chat/completions');
    expect(r.ok && r.endpoint).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(r.ok && r.baseUrl).toBe('https://openrouter.ai/api/v1');
  });

  it('сохраняет порт в адресе, но разрешение запрашивает на хост', () => {
    const r = normalizeBaseUrl('https://llm.example.com:8443/v1');
    expect(r.ok && r.endpoint).toBe('https://llm.example.com:8443/v1/chat/completions');
    expect(r.ok && r.permissionPattern).toBe('https://llm.example.com/*');
  });

  it.each([
    ['', 'Укажите Base URL'],
    ['not a url', 'Некорректный адрес'],
    ['http://api.openai.com/v1', 'Нужен адрес, начинающийся с https://'],
    ['http://localhost:11434/v1', 'Нужен адрес, начинающийся с https://'],
    ['https://user:pass@api.example.com/v1', 'Логин и пароль в адресе не допускаются'],
    ['https://api.example.com/v1?key=1', 'Адрес не должен содержать ? или #'],
    ['https://api.example.com/v1#x', 'Адрес не должен содержать ? или #'],
  ])('отклоняет %j', (input, error) => {
    expect(normalizeBaseUrl(input)).toEqual({ ok: false, error });
  });
});
