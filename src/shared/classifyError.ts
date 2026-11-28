import type { ErrorInfo } from './types';
import { readUsage, type TokenUsage } from './diagnostics';

interface ProviderError {
  message?: string;
  code?: string;
  type?: string;
  param?: string;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** Достаёт ошибку из тела ответа провайдера (формат OpenAI и распространённые варианты). */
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
    // не JSON — сообщение провайдера неизвестно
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

/**
 * HTTP-ошибка провайдера → категория для интерфейса.
 * «Ошибка модели» ставится только когда причину назвал сам провайдер (code/param).
 */
export function classifyHttpError(status: number, body: string, retryAfter: string | null, model: string): ErrorInfo {
  const pe = extractProviderError(body);
  const msg = pe.message ? clip(pe.message) : '';
  const suffix = msg ? `: ${msg}` : '';
  const code = `${pe.code ?? ''} ${pe.type ?? ''}`.toLowerCase();

  if (status === 401) {
    return { category: 'auth', status, message: `Провайдер отклонил ключ (401)${suffix}`, openOptions: true, retryable: false };
  }
  if (status === 403) {
    return { category: 'auth', status, message: `Доступ запрещён (403)${suffix}`, openOptions: true, retryable: false };
  }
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
      return {
        category: 'model',
        status,
        message: `Контекст слишком длинный для модели — по данным провайдера${suffix}. Очистите диалог или уменьшите выделение`,
        retryable: false,
      };
    }
    if (code.includes('model_not_found') || pe.param === 'model') {
      return { category: 'model', status, message: `Провайдер: модель «${model}» недоступна${suffix}`, openOptions: true, retryable: false };
    }
    if (status === 404) {
      return { category: 'provider', status, message: `Адрес не найден (404)${suffix}. Проверьте Base URL`, openOptions: true, retryable: false };
    }
    return { category: 'provider', status, message: `Провайдер вернул ошибку ${status}${suffix}`, retryable: true };
  }
  return { category: 'provider', status, message: `Сервер провайдера ответил ${status}${suffix}`, retryable: true };
}

export type ParsedChat =
  | { ok: true; content: string; truncated: boolean; refusal: boolean; usage?: TokenUsage }
  | { ok: false; error: ErrorInfo };

export function parseChatResponse(body: string): ParsedChat {
  const bad = (detail: string): ParsedChat => ({
    ok: false,
    error: {
      category: 'bad_response',
      message: `Ответ не похож на Chat Completions (${detail}). Проверьте Base URL`,
      openOptions: true,
      retryable: true,
    },
  });
  let j: unknown;
  try {
    j = JSON.parse(body);
  } catch {
    return bad('не JSON');
  }
  if (!j || typeof j !== 'object') return bad('не объект');
  const choices = (j as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return bad('нет choices');
  const first = choices[0] as { message?: unknown; finish_reason?: unknown } | null;
  const m = first?.message as { content?: unknown; refusal?: unknown } | undefined;
  if (!m || typeof m !== 'object') return bad('нет message');

  let content = '';
  if (typeof m.content === 'string') content = m.content;
  else if (Array.isArray(m.content)) {
    content = m.content
      .map((p: unknown) => (p && typeof p === 'object' && typeof (p as { text?: unknown }).text === 'string' ? (p as { text: string }).text : ''))
      .join('');
  } else if (m.content !== null && m.content !== undefined) return bad('content не строка');

  const truncated = first?.finish_reason === 'length';
  // The provider's content filter stopped the reply: what came before the stop is not a complete answer.
  const filtered = first?.finish_reason === 'content_filter';
  const refusal = typeof m.refusal === 'string' ? m.refusal : '';
  // The provider's token counts, if it sent them: kept as they are, never priced.
  const usage = readUsage((j as { usage?: unknown }).usage);
  if (!content.trim() && refusal) return { ok: true, content: refusal, truncated, refusal: true, usage };
  if (!content.trim()) {
    return {
      ok: false,
      error: truncated
        ? { category: 'model', message: 'Модель не вернула текст: исчерпан лимит длины (по данным провайдера)', retryable: true }
        : filtered
        ? { category: 'model', message: 'Провайдер остановил ответ фильтром содержимого (content_filter)', retryable: true }
        : { category: 'bad_response', message: 'Модель вернула пустой ответ', retryable: true },
    };
  }
  return { ok: true, content, truncated, refusal: filtered, usage };
}
