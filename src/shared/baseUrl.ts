export type BaseUrlResult =
  | {
      ok: true;
      baseUrl: string;
      origin: string;
      host: string;
      endpoint: string;
      /** Шаблон для chrome.permissions: https://<host>/* */
      permissionPattern: string;
    }
  | { ok: false; error: string };

/**
 * Нормализует Base URL OpenAI-совместимого провайдера.
 * Только https, без логина/пароля, query и fragment; хвостовые `/` и `/chat/completions` срезаются.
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
  if (url.protocol !== 'https:') return { ok: false, error: 'Нужен адрес, начинающийся с https://' };
  if (url.username || url.password) return { ok: false, error: 'Логин и пароль в адресе не допускаются' };
  if (url.search || url.hash || raw.includes('?') || raw.includes('#')) {
    return { ok: false, error: 'Адрес не должен содержать ? или #' };
  }
  let path = url.pathname.replace(/\/+$/, '');
  path = path.replace(/\/chat\/completions$/i, '').replace(/\/+$/, '');
  const baseUrl = `${url.origin}${path}`;
  return {
    ok: true,
    baseUrl,
    origin: url.origin,
    host: url.host,
    endpoint: `${baseUrl}/chat/completions`,
    permissionPattern: `https://${url.hostname}/*`,
  };
}
