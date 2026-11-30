import type { ChatMessage, ErrorInfo, TokenUsage } from './types';
import { classifyHttpError, maskSecret } from './errors';
import { SseEventTooLarge, SseParser } from './sse';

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

/** Body size read for an error status: enough for any provider message. */
const ERROR_BODY_MAX_BYTES = 64 * 1024;

/**
 * Settles with `p`, or rejects as soon as `signal` aborts, even if whatever produced `p` ignores the signal (a fetch
 * implementation or a body stream that never ends). A promise given up this way gets a no-op catch, so a late
 * failure is not an unhandled rejection; a late success goes to `onLate` (for example, to release a response body).
 */
function untilAbort<T>(p: Promise<T>, signal: AbortSignal, onLate?: (value: T) => void): Promise<T> {
  const abandon = (): void =>
    void p.then(
      (v) => onLate?.(v),
      () => undefined,
    );
  if (signal.aborted) {
    abandon();
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      abandon();
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}

/** A response that arrived after the request was stopped: nobody will read it, so its connection is released. */
function dropLate(res: Response): void {
  try {
    void res.body?.cancel().catch(() => undefined);
  } catch {
    // locked or already released
  }
}

/** Releases a body without waiting: a stream whose cancel never finishes must not hold up the answer. */
function release(reader: ReadableStreamDefaultReader<Uint8Array>): void {
  try {
    void reader.cancel().catch(() => undefined);
  } catch {
    // already released
  }
}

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

/**
 * Reads a whole body with a size limit; used for errors, for plain replies and for providers that ignore `stream`.
 * The body is released on every way out: limit, abort, timeout or a broken connection.
 */
async function readAll(res: Response, max: number, signal: AbortSignal, onChunk?: () => void): Promise<string> {
  if (!res.body) {
    const text = await untilAbort(res.text(), signal);
    if (text.length > max) throw new TooLarge();
    return text;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let out = '';
  let complete = false;
  try {
    for (;;) {
      const { done, value } = await untilAbort(reader.read(), signal);
      if (done) break;
      onChunk?.();
      total += value.byteLength;
      if (total > max) throw new TooLarge();
      out += decoder.decode(value, { stream: true });
    }
    complete = true;
    return out + decoder.decode();
  } finally {
    if (!complete) release(reader);
  }
}

/** What the stream said so far. Success needs [DONE] or a finish reason: a stream that just stops is not complete. */
interface StreamState {
  content: string;
  refusal: string;
  finish: unknown;
  usage?: TokenUsage;
  sawDone: boolean;
  cut: boolean;
  /** The model asked for a tool call (tool_calls or the older function_call). */
  tool: boolean;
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
  const first = choices[0] as { message?: { content?: unknown; refusal?: unknown; tool_calls?: unknown; function_call?: unknown }; finish_reason?: unknown } | null;
  const content = partText(first?.message?.content);
  if (content === null || !first?.message) return { ok: false, error: badResponse('нет message') };
  const refusal = typeof first.message.refusal === 'string' ? first.message.refusal : '';
  const tool = hasToolCall(first.message.tool_calls, first.message.function_call);
  // the same limit as a streamed answer
  const cut = content.length > ANSWER_MAX_CHARS;
  return finishText(cut ? content.slice(0, ANSWER_MAX_CHARS) : content, refusal, cut ? 'length' : first.finish_reason, readUsage((j as { usage?: unknown }).usage), tool);
}

/** FloatAI sends no tools. A reply that asks for one is not a finished text answer. */
const TOOL_FINISH = new Set(['tool_calls', 'function_call']);
function hasToolCall(toolCalls: unknown, functionCall: unknown): boolean {
  return (Array.isArray(toolCalls) && toolCalls.length > 0) || (!!functionCall && typeof functionCall === 'object');
}

const toolError: ErrorInfo = {
  category: 'model',
  message: 'Модель запросила вызов инструмента. FloatAI не выполняет инструменты, поэтому ответ не завершён. Повторите или выберите другую модель',
  retryable: true,
};

function finishText(content: string, refusal: string, finish: unknown, usage?: TokenUsage, tool = false) {
  if (tool || (typeof finish === 'string' && TOOL_FINISH.has(finish))) return { ok: false as const, error: toolError };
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

  const st: StreamState = { content: '', refusal: '', finish: null, sawDone: false, cut: false, tool: false };
  const mask = (s: string): string => maskSecret(s, cfg.apiKey);
  const fail = (error: ErrorInfo): ChatResult => ({
    ok: false,
    error: { ...error, message: mask(error.message) },
    partial: mask(st.content),
    durationMs: Date.now() - started,
  });
  const transport = (): ErrorInfo => {
    if (timedOut) {
      return { category: 'timeout', message: `Нет ответа за ${Math.round(cfg.timeoutMs / 1000)} с. Провайдер мог успеть обработать запрос`, retryable: true };
    }
    if (opts.signal.aborted) return { category: 'aborted', message: 'Остановлено', retryable: true };
    return { category: 'network', message: `Не удалось соединиться с ${cfg.host} (сеть, прокси или сертификат)`, retryable: true };
  };
  const tooLarge: ErrorInfo = { category: 'bad_response', message: 'Ответ провайдера слишком большой', retryable: false };

  /** One `data:` payload of the stream. Returns an error to stop with, or null. */
  const handle = (data: string): ErrorInfo | null => {
    if (st.sawDone || st.cut) return null;
    if (data.trim() === '[DONE]') {
      st.sawDone = true;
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
    // the provider's text is masked before it is shortened, so no part of the key can survive the cut
    if (o.error) return classifyHttpError(500, mask(JSON.stringify({ error: o.error })), null, cfg.model);
    st.usage = readUsage(o.usage) ?? st.usage;
    if (!Array.isArray(o.choices) || o.choices.length === 0) return null;
    const c = o.choices[0] as { delta?: { content?: unknown; refusal?: unknown; tool_calls?: unknown; function_call?: unknown }; finish_reason?: unknown } | null;
    if (hasToolCall(c?.delta?.tool_calls, c?.delta?.function_call)) st.tool = true;
    const piece = partText(c?.delta?.content);
    if (piece) st.content += piece;
    if (typeof c?.delta?.refusal === 'string') st.refusal += c.delta.refusal;
    if (c?.finish_reason) st.finish = c.finish_reason;
    if (st.content.length > ANSWER_MAX_CHARS) {
      st.content = st.content.slice(0, ANSWER_MAX_CHARS);
      st.cut = true;
    }
    return null;
  };

  /** The end of a stream: complete only with [DONE] or a finish reason. */
  const finishStream = (): ChatResult => {
    if (!st.sawDone && !st.finish && !st.cut) {
      return fail({ category: 'network', message: `Соединение с ${cfg.host} закрылось до конца ответа. Получена только часть текста`, retryable: true });
    }
    const r = finishText(st.content, st.refusal, st.cut ? 'length' : st.finish, st.usage, st.tool);
    if (!r.ok) return fail(r.error);
    return { ...r, content: mask(r.content), durationMs: Date.now() - started };
  };

  try {
    let res: Response;
    try {
      res = await untilAbort(
        opts.fetchImpl(cfg.endpoint, {
          method: 'POST',
          headers: { ...authHeaders(cfg.apiKey), 'Content-Type': 'application/json', Accept: stream ? 'text/event-stream' : 'application/json' },
          body: JSON.stringify(stream ? { model: cfg.model, messages, stream: true } : { model: cfg.model, messages }),
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          redirect: 'error',
          cache: 'no-store',
          signal: ctl.signal,
        }),
        ctl.signal,
        dropLate,
      );
    } catch {
      return fail(transport());
    }
    arm();

    if (!res.ok) {
      let body = '';
      try {
        body = await readAll(res, ERROR_BODY_MAX_BYTES, ctl.signal, arm);
      } catch {
        // the status alone is enough to explain the failure
      }
      // the user's stop wins over an error the provider was still sending
      if (opts.signal.aborted) return fail(transport());
      return fail(classifyHttpError(res.status, mask(body), res.headers.get('retry-after'), cfg.model));
    }

    const type = (res.headers.get('content-type') ?? '').toLowerCase();
    if (!stream || !type.includes('text/event-stream') || !res.body) {
      let body: string;
      try {
        body = await readAll(res, RESPONSE_MAX_BYTES, ctl.signal, arm);
      } catch (e) {
        if (e instanceof TooLarge) return fail(tooLarge);
        return fail(transport());
      }
      // Some proxies send a stream with a wrong content type. It is read as a stream, not refused.
      if (stream && /^\s*(data|:|event)/.test(body) && !/^\s*[[{]/.test(body)) {
        try {
          const parser = new SseParser();
          for (const d of [...parser.push(body), ...parser.flush()]) {
            const err = handle(d);
            if (err) return fail(err);
          }
        } catch (e) {
          return fail(e instanceof SseEventTooLarge ? badResponse('событие потока слишком большое') : badResponse('поток не читается'));
        }
        if (st.content) opts.onText?.(mask(st.content));
        return finishStream();
      }
      const r = finishPlain(body);
      if (!r.ok) return fail(r.error);
      st.content = r.content;
      opts.onText?.(mask(st.content));
      return { ...r, content: mask(r.content), durationMs: Date.now() - started };
    }

    const parser = new SseParser();
    const decoder = new TextDecoder();
    const reader = res.body.getReader();
    let bytes = 0;
    const feed = (text: string): ErrorInfo | null => {
      for (const d of parser.push(text)) {
        const err = handle(d);
        if (err) return err;
        if (st.sawDone || st.cut) break;
      }
      return null;
    };

    try {
      while (!st.sawDone && !st.cut) {
        const { done: end, value } = await untilAbort(reader.read(), ctl.signal);
        if (end) {
          // the last bytes may complete a character, and the last event may lack its blank line
          const err = feed(decoder.decode());
          if (err) return fail(err);
          for (const d of parser.flush()) {
            const e2 = handle(d);
            if (e2) return fail(e2);
          }
          break;
        }
        arm();
        bytes += value.byteLength;
        if (bytes > RESPONSE_MAX_BYTES * 4) return fail(tooLarge);
        const before = st.content.length;
        const err = feed(decoder.decode(value, { stream: true }));
        if (err) return fail(err);
        if (st.content.length !== before) opts.onText?.(mask(st.content));
      }
    } catch (e) {
      if (e instanceof SseEventTooLarge) return fail(badResponse('событие потока слишком большое'));
      return fail(transport());
    } finally {
      release(reader);
    }
    return finishStream();
  } finally {
    if (timer) clearTimeout(timer);
    opts.signal.removeEventListener('abort', onAbort);
  }
}

export type ModelList = { ok: true; models: string[] } | { ok: false; error: string };

export async function listModels(baseUrl: string, apiKey: string, fetchImpl: FetchLike, timeoutMs = 15_000): Promise<ModelList> {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const response = await untilAbort(
      fetchImpl(`${baseUrl}/models`, {
        headers: authHeaders(apiKey),
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'error',
        cache: 'no-store',
        signal,
      }),
      signal,
      dropLate,
    );
    if (!response.ok) {
      if (response.body) release(response.body.getReader());
      if (response.status === 401 || response.status === 403) return { ok: false, error: 'Провайдер не разрешил чтение списка. Проверьте ключ.' };
      if (response.status === 404 || response.status === 405) return { ok: false, error: 'Провайдер не выдаёт список моделей. Введите модель вручную.' };
      return { ok: false, error: `Не удалось загрузить модели (HTTP ${response.status}).` };
    }
    const payload = JSON.parse(await readAll(response, RESPONSE_MAX_BYTES, signal)) as { data?: Array<{ id?: unknown }>; models?: Array<{ name?: unknown }> } | null;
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
