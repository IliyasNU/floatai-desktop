import type { ErrorInfo } from './types';

/** Ported from the extension (src/shared/classifyError.ts) without browser APIs. */
interface ProviderError {
  message?: string;
  code?: string;
  type?: string;
  param?: string;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

export function extractProviderError(body: string): ProviderError {
  try {
    const j: unknown = JSON.parse(body);
    if (j && typeof j === 'object') {
      const o = j as Record<string, unknown>;
      const e = o.error;
      if (typeof e === 'string') return { message: e };
      if (e && typeof e === 'object') {
        const eo = e as Record<string, unknown>;
        return {
          message: str(eo.message),
          code: str(eo.code) ?? (typeof eo.code === 'number' ? String(eo.code) : undefined),
          type: str(eo.type),
          param: str(eo.param),
        };
      }
      if (typeof o.message === 'string') return { message: o.message };
      if (typeof o.detail === 'string') return { message: o.detail };
    }
  } catch {
    // not JSON: the provider's message is unknown
  }
  return {};
}

export function clip(s: string, n = 300): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

export function parseRetryAfter(v: string | null, now = Date.now()): number | undefined {
  if (!v) return undefined;
  const trimmed = v.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.min(3600, Math.ceil(Number(trimmed)));
  const d = Date.parse(trimmed);
  if (!Number.isNaN(d)) return Math.min(3600, Math.max(0, Math.ceil((d - now) / 1000)));
  return undefined;
}

/** The key never reaches the window or the log, even if a provider echoes it back. */
export function maskSecret(text: string, key: string): string {
  return key.length < 6 ? text : text.split(key).join('•••');
}

export function classifyHttpError(status: number, body: string, retryAfter: string | null, model: string): ErrorInfo {
  const pe = extractProviderError(body);
  const msg = pe.message ? clip(pe.message) : '';
  const suffix = msg ? `: ${msg}` : '';
  const code = `${pe.code ?? ''} ${pe.type ?? ''}`.toLowerCase();

  if (status === 401) return { category: 'auth', status, message: `Провайдер отклонил ключ (401)${suffix}`, openSettings: true, retryable: false };
  if (status === 403) return { category: 'auth', status, message: `Доступ запрещён (403)${suffix}`, openSettings: true, retryable: false };
  if (status === 429) {
    if (code.includes('insufficient_quota')) {
      return { category: 'rate_limit', status, message: `Квота или баланс исчерпаны — по данным провайдера${suffix}`, retryable: false };
    }
    const ra = parseRetryAfter(retryAfter);
    return {
      category: 'rate_limit',
      status,
      message: ra !== undefined ? `Слишком много запросов. Повторите через ${ra} с` : 'Слишком много запросов. Повторите позже',
      retryAfterSec: ra,
      retryable: true,
    };
  }
  if (status >= 400 && status < 500) {
    if (code.includes('context_length_exceeded') || code.includes('string_above_max_length')) {
      return { category: 'model', status, message: `Контекст слишком длинный для модели${suffix}. Начните новый диалог`, retryable: false };
    }
    if (code.includes('model_not_found') || pe.param === 'model') {
      return { category: 'model', status, message: `Модель «${model}» недоступна${suffix}`, openSettings: true, retryable: false };
    }
    if (status === 404) {
      return { category: 'provider', status, message: `Адрес не найден (404)${suffix}. Проверьте Base URL`, openSettings: true, retryable: false };
    }
    return { category: 'provider', status, message: `Провайдер вернул ошибку ${status}${suffix}`, retryable: true };
  }
  return { category: 'provider', status, message: `Сервер провайдера ответил ${status}${suffix}`, retryable: true };
}
