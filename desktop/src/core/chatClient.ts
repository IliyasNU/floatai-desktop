import type { ChatMessage, ErrorInfo, TokenUsage } from './types';
import { classifyHttpError, maskSecret } from './errors';
import { SseParser } from './sse';

export const RESPONSE_MAX_BYTES = 4 * 1024 * 1024;
export const ANSWER_MAX_CHARS = 200_000;

export interface ChatConfig {
  endpoint: string;
  apiKey: string;
  model: string;
  /** Time allowed for the first byte and for every pause between bytes. */
  timeoutMs: number;
  host: string;
}

export type ChatResult =
  | { ok: true; content: string; truncated: boolean; refusal: boolean; usage?: TokenUsage; durationMs: number }
  | { ok: false; error: ErrorInfo; partial: string; durationMs: number };

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface StreamOptions {
  signal: AbortSignal;
  /** Called with the whole answer so far (already masked), as it grows. */
  onText?: (text: string) => void;
  fetchImpl: FetchLike;
  /** Ask for a streamed answer. The connection test uses a plain reply. */
  stream?: boolean;
}

class TooLarge extends Error {}

function authHeaders(apiKey: string): Record<string, string> {
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}

function readUsage(u: unknown): TokenUsage | undefined {
  if (!u || typeof u !== 'object') return undefined;
  const o = u as Record<string, unknown>;
  const n = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
  const usage = { prompt: n(o.prompt_tokens), completion: n(o.completion_tokens), total: n(o.total_tokens) };
  return usage.prompt === undefined && usage.completion === undefined && usage.total === undefined ? undefined : usage;
}

function partText(content: unknown): string | null {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((p: unknown) => (p && typeof p === 'object' && typeof (p as { text?: unknown }).text === 'string' ? (p as { text: string }).text : ''))
      .join('');
  }
  return content === null || content === undefined ? '' : null;
}

const badResponse = (detail: string): ErrorInfo => ({
  category: 'bad_response',
  message: `Ответ не похож на Chat Completions (${detail}). Проверьте Base URL`,
  openSettings: true,
  retryable: true,
});

/** Reads a whole body with a size limit; used for errors and for providers that ignore `stream`. */
async function readAll(res: Response, max: number, onChunk?: () => void): Promise<string> {
  if (!res.body) {
    const text = await res.text();
    if (text.length > max) throw new TooLarge();
    return text;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let out = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    onChunk?.();
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw new TooLarge();
    }
    out += decoder.decode(value, { stream: true });
  }
  return out + decoder.decode();
}

/** Finishes a whole (not streamed) Chat Completions reply. */
function finishPlain(body: string): { ok: true; content: string; truncated: boolean; refusal: boolean; usage?: TokenUsage } | { ok: false; error: ErrorInfo } {
  let j: unknown;
  try {
    j = JSON.parse(body);
  } catch {
    return { ok: false, error: badResponse('не JSON') };
  }
  const choices = (j as { choices?: unknown } | null)?.choices;
  if (!Array.isArray(choices) || choices.length === 0) return { ok: false, error: badResponse('нет choices') };
  const first = choices[0] as { message?: { content?: unknown; refusal?: unknown }; finish_reason?: unknown } | null;
  const content = partText(first?.message?.content);
  if (content === null || !first?.message) return { ok: false, error: badResponse('нет message') };
  const refusal = typeof first.message.refusal === 'string' ? first.message.refusal : '';
  return finishText(content, refusal, first.finish_reason, readUsage((j as { usage?: unknown }).usage));
}

function finishText(content: string, refusal: string, finish: unknown, usage?: TokenUsage) {
  const truncated = finish === 'length';
  const filtered = finish === 'content_filter';
  if (!content.trim() && refusal) return { ok: true as const, content: refusal, truncated, refusal: true, usage };
  if (!content.trim()) {
    return {
      ok: false as const,
      error: truncated
        ? ({ category: 'model', message: 'Модель не вернула текст: исчерпан лимит длины', retryable: true } as ErrorInfo)
        : filtered
          ? ({ category: 'model', message: 'Провайдер остановил ответ фильтром содержимого', retryable: true } as ErrorInfo)
          : ({ category: 'bad_response', message: 'Модель вернула пустой ответ', retryable: true } as ErrorInfo),
    };
  }
  return { ok: true as const, content, truncated, refusal: filtered, usage };
}

/**
 * One request to POST <baseUrl>/chat/completions. The body holds only model, messages and stream.
 * The key goes only to the configured endpoint; redirects are refused. No automatic retries.
 */
export async function streamChat(cfg: ChatConfig, messages: ChatMessage[], opts: StreamOptions): Promise<ChatResult> {
  const started = Date.now();
  const stream = opts.stream ?? true;
  const ctl = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      ctl.abort();
    }, cfg.timeoutMs);
  };
  const onAbort = (): void => ctl.abort();
  if (opts.signal.aborted) ctl.abort();
  else opts.signal.addEventListener('abort', onAbort, { once: true });
  arm();

  let content = '';
  let refusal = '';
  const mask = (s: string): string => maskSecret(s, cfg.apiKey);
  const fail = (error: ErrorInfo): ChatResult => ({
    ok: false,
    error: { ...error, message: mask(error.message) },
    partial: mask(content),
    durationMs: Date.now() - started,
  });
  const transport = (): ErrorInfo => {
    if (timedOut) {
      return { category: 'timeout', message: `Нет ответа за ${Math.round(cfg.timeoutMs / 1000)} с. Провайдер мог успеть обработать запрос`, retryable: true };
    }
    if (opts.signal.aborted) return { category: 'aborted', message: 'Остановлено', retryable: true };
    return { category: 'network', message: `Не удалось соединиться с ${cfg.host} (сеть, прокси или сертификат)`, retryable: true };
  };

  try {
    let res: Response;
    try {
      res = await opts.fetchImpl(cfg.endpoint, {
        method: 'POST',
        headers: { ...authHeaders(cfg.apiKey), 'Content-Type': 'application/json', Accept: stream ? 'text/event-stream' : 'application/json' },
        body: JSON.stringify(stream ? { model: cfg.model, messages, stream: true } : { model: cfg.model, messages }),
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'error',
        cache: 'no-store',
        signal: ctl.signal,
      });
    } catch {
      return fail(transport());
    }
    arm();

    if (!res.ok) {
      let body = '';
      try {
        body = await readAll(res, 64 * 1024, arm);
      } catch {
        // the status alone is enough to explain the failure
      }
      return fail(classifyHttpError(res.status, body, res.headers.get('retry-after'), cfg.model));
    }

    const type = (res.headers.get('content-type') ?? '').toLowerCase();
    if (!stream || !type.includes('text/event-stream') || !res.body) {
      let body: string;
      try {
        body = await readAll(res, RESPONSE_MAX_BYTES, arm);
      } catch (e) {
        if (e instanceof TooLarge) return fail({ category: 'bad_response', message: 'Ответ провайдера слишком большой', retryable: false });
        return fail(transport());
      }
      const r = finishPlain(body);
      if (!r.ok) return fail(r.error);
      content = r.content;
      opts.onText?.(mask(content));
      return { ...r, content: mask(r.content), durationMs: Date.now() - started };
    }

    const parser = new SseParser();
    const decoder = new TextDecoder();
    const reader = res.body.getReader();
    let finish: unknown = null;
    let usage: TokenUsage | undefined;
    let bytes = 0;
    let done = false;
    let cut = false;

    const handle = (data: string): ErrorInfo | null => {
      if (data.trim() === '[DONE]') {
        done = true;
        return null;
      }
      let j: unknown;
      try {
        j = JSON.parse(data);
      } catch {
        return badResponse('поток не JSON');
      }
      if (!j || typeof j !== 'object') return badResponse('поток не объект');
      const o = j as { error?: unknown; choices?: unknown; usage?: unknown };
      if (o.error) return classifyHttpError(500, JSON.stringify({ error: o.error }), null, cfg.model);
      usage = readUsage(o.usage) ?? usage;
      if (!Array.isArray(o.choices) || o.choices.length === 0) return null;
      const c = o.choices[0] as { delta?: { content?: unknown; refusal?: unknown }; finish_reason?: unknown } | null;
      const piece = partText(c?.delta?.content);
      if (piece) content += piece;
      if (typeof c?.delta?.refusal === 'string') refusal += c.delta.refusal;
      if (c?.finish_reason) finish = c.finish_reason;
      if (content.length > ANSWER_MAX_CHARS) {
        content = content.slice(0, ANSWER_MAX_CHARS);
        cut = true;
        done = true;
      }
      return null;
    };

    try {
      while (!done) {
        const { done: end, value } = await reader.read();
        if (end) {
          for (const d of parser.flush()) {
            const err = handle(d);
            if (err) return fail(err);
          }
          break;
        }
        arm();
        bytes += value.byteLength;
        if (bytes > RESPONSE_MAX_BYTES * 4) return fail({ category: 'bad_response', message: 'Ответ провайдера слишком большой', retryable: false });
        const before = content.length;
        for (const d of parser.push(decoder.decode(value, { stream: true }))) {
          const err = handle(d);
          if (err) return fail(err);
          if (done) break;
        }
        if (content.length !== before) opts.onText?.(mask(content));
      }
    } catch {
      return fail(transport());
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    const r = finishText(content, refusal, cut ? 'length' : finish, usage);
    if (!r.ok) return fail(r.error);
    return { ...r, content: mask(r.content), durationMs: Date.now() - started };
  } finally {
    if (timer) clearTimeout(timer);
    opts.signal.removeEventListener('abort', onAbort);
  }
}

export type ModelList = { ok: true; models: string[] } | { ok: false; error: string };

export async function listModels(baseUrl: string, apiKey: string, fetchImpl: FetchLike, timeoutMs = 15_000): Promise<ModelList> {
  try {
    const response = await fetchImpl(`${baseUrl}/models`, {
      headers: authHeaders(apiKey),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) return { ok: false, error: 'Провайдер не разрешил чтение списка. Проверьте ключ.' };
      if (response.status === 404 || response.status === 405) return { ok: false, error: 'Провайдер не выдаёт список моделей. Введите модель вручную.' };
      return { ok: false, error: `Не удалось загрузить модели (HTTP ${response.status}).` };
    }
    const payload = JSON.parse(await readAll(response, RESPONSE_MAX_BYTES)) as { data?: Array<{ id?: unknown }>; models?: Array<{ name?: unknown }> } | null;
    const raw = Array.isArray(payload?.data) ? payload.data.map((m) => m?.id) : null;
    if (!raw) return { ok: false, error: 'Список моделей в неизвестном формате. Введите модель вручную.' };
    const ids = raw.filter(
      (id): id is string =>
        typeof id === 'string' && id.length > 0 && id.length <= 200 && !/\s/.test(id) && (apiKey.length < 6 || !id.includes(apiKey)),
    );
    return { ok: true, models: [...new Set(ids)].sort((a, b) => a.localeCompare(b)) };
  } catch {
    return { ok: false, error: 'Не удалось загрузить модели. Проверьте адрес и соединение или введите модель вручную.' };
  }
}
