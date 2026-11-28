import type { ChatMessage } from '../shared/contextBuilder';
import type { ErrorInfo } from '../shared/types';
import type { TokenUsage } from '../shared/diagnostics';
import { classifyHttpError, parseChatResponse } from '../shared/classifyError';
import { RESPONSE_MAX_BYTES } from '../shared/constants';

export interface AdapterConfig {
  endpoint: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
  host: string;
}

export type AdapterResult =
  | { ok: true; content: string; truncated: boolean; refusal: boolean; status: number; durationMs: number; usage?: TokenUsage }
  | { ok: false; error: ErrorInfo; durationMs: number };

class TooLargeError extends Error {}

async function readBody(res: Response, max: number): Promise<string> {
  const declared = Number(res.headers.get('content-length') ?? '0');
  if (declared > max) throw new TooLargeError();
  if (!res.body) {
    const text = await res.text();
    if (text.length > max) throw new TooLargeError();
    return text;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw new TooLargeError();
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    all.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

/** The key never reaches the page, even if a provider or model echoes it back. */
export function maskSecret(text: string, key: string): string {
  return key.length < 6 ? text : text.split(key).join('•••');
}

function maskKey(err: ErrorInfo, key: string): ErrorInfo {
  return { ...err, message: maskSecret(err.message, key) };
}

function transportError(user: AbortSignal, timeout: AbortSignal, cfg: AdapterConfig): ErrorInfo {
  if (timeout.aborted) {
    return {
      category: 'timeout',
      message: `Нет ответа за ${Math.round(cfg.timeoutMs / 1000)} с. Провайдер мог успеть обработать запрос`,
      retryable: true,
    };
  }
  if (user.aborted) return { category: 'aborted', message: 'Остановлено', retryable: true };
  return {
    category: 'network',
    message: `Не удалось соединиться с ${cfg.host} (сеть, сертификат или перенаправление)`,
    retryable: true,
  };
}

/**
 * Запрос к модели: POST <baseUrl>/chat/completions.
 * Тело — только model и messages. Ключ уходит только на настроенный endpoint, cookies не отправляются,
 * перенаправления запрещены. Повторов нет: любой повтор — только по явному действию пользователя.
 */
export async function chatCompletion(
  cfg: AdapterConfig,
  messages: ChatMessage[],
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<AdapterResult> {
  const started = Date.now();
  const timeoutCtl = new AbortController();
  const combined = new AbortController();
  const onAbort = (): void => combined.abort();
  const timer = setTimeout(() => timeoutCtl.abort(), cfg.timeoutMs);
  timeoutCtl.signal.addEventListener('abort', onAbort, { once: true });
  if (signal.aborted) combined.abort();
  else signal.addEventListener('abort', onAbort, { once: true });
  const fail = (error: ErrorInfo): AdapterResult => ({ ok: false, error: maskKey(error, cfg.apiKey), durationMs: Date.now() - started });

  try {
    let res: Response;
    try {
      res = await fetchImpl(cfg.endpoint, {
        method: 'POST',
        headers: { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: cfg.model, messages }),
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'error',
        cache: 'no-store',
        signal: combined.signal,
      });
    } catch {
      return fail(transportError(signal, timeoutCtl.signal, cfg));
    }

    let body: string;
    try {
      body = await readBody(res, RESPONSE_MAX_BYTES);
    } catch (e) {
      if (e instanceof TooLargeError) {
        return fail({ category: 'bad_response', message: 'Ответ провайдера больше 2 МБ', retryable: false });
      }
      return fail(transportError(signal, timeoutCtl.signal, cfg));
    }

    if (!res.ok) return fail(classifyHttpError(res.status, body, res.headers.get('retry-after'), cfg.model));
    const parsed = parseChatResponse(body);
    if (!parsed.ok) return fail(parsed.error);
    return {
      ok: true,
      content: maskSecret(parsed.content, cfg.apiKey),
      truncated: parsed.truncated,
      refusal: parsed.refusal,
      usage: parsed.usage,
      status: res.status,
      durationMs: Date.now() - started,
    };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

export async function listModels(baseUrl: string, apiKey: string): Promise<{ models: string[] } | { error: string }> {
  try {
    const response = await fetch(`${baseUrl}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) return { error: 'Провайдер не разрешил чтение списка. Проверьте ключ и его права.' };
      if (response.status === 404 || response.status === 405) return { error: 'Провайдер не выдаёт список моделей. Введите модель вручную.' };
      return { error: `Не удалось загрузить модели (HTTP ${response.status}).` };
    }
    const payload = JSON.parse(await readBody(response, RESPONSE_MAX_BYTES)) as { data?: Array<{ id?: unknown }> } | null;
    if (!Array.isArray(payload?.data)) return { error: 'Провайдер вернул список в неизвестном формате. Введите модель вручную.' };
    const ids = payload.data.map((entry) => entry?.id).filter((id): id is string =>
      typeof id === 'string' && id.length > 0 && id.length <= 200 && !/\s/.test(id) &&
      id !== apiKey && (apiKey.length < 6 || !id.includes(apiKey)),
    );
    return { models: [...new Set(ids)].sort((a, b) => a.localeCompare(b)) };
  } catch {
    return { error: 'Не удалось загрузить модели. Проверьте адрес и соединение или введите модель вручную.' };
  }
}
