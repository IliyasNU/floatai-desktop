export type BaseUrlResult =
  | { ok: true; baseUrl: string; origin: string; host: string; endpoint: string; local: boolean }
  | { ok: false; error: string };

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Normalizes the Base URL of an OpenAI-compatible provider. Only https, or plain http to this computer (Ollama,
 * LM Studio, test servers). No login, query or fragment; a trailing `/` and `/chat/completions` are removed.
 */
export function normalizeBaseUrl(input: string): BaseUrlResult {
  const raw = input.trim();
  if (!raw) return { ok: false, error: 'Укажите Base URL' };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: 'Некорректный адрес' };
  }
  const local = LOOPBACK.has(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    return { ok: false, error: 'Нужен адрес https://. Обычный http разрешён только для localhost' };
  }
  if (url.username || url.password) return { ok: false, error: 'Логин и пароль в адресе не допускаются' };
  if (url.search || url.hash || raw.includes('?') || raw.includes('#')) return { ok: false, error: 'Адрес не должен содержать ? или #' };
  let path = url.pathname.replace(/\/+$/, '');
  path = path.replace(/\/chat\/completions$/i, '').replace(/\/+$/, '');
  const baseUrl = `${url.origin}${path}`;
  return { ok: true, baseUrl, origin: url.origin, host: url.host, endpoint: `${baseUrl}/chat/completions`, local };
}
