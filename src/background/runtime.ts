import type { ServerEvent } from '../shared/types';
import { KEEPALIVE_MS } from '../shared/constants';

/** Подключённое окно: один порт на документ основного фрейма. */
export interface Conn {
  port: chrome.runtime.Port;
  tabId: number;
  documentId: string;
  origin: string;
  host: string;
  visible: boolean;
  minimized: boolean;
}

export type AbortReason = 'stop' | 'clear' | 'left' | 'config' | 'permission';

interface Running {
  controller: AbortController;
  documentId: string;
  host: string;
}

export const connections = new Map<string, Conn>();
const running = new Map<string, Running>();
let holds = 0;
let keepAlive: ReturnType<typeof setInterval> | null = null;

/**
 * Worker останавливается после 30 с простоя; вызов API расширения сбрасывает таймер.
 * Пока идёт запрос (ограничен таймаутом ≤ 180 с), раз в 20 с вызываем getPlatformInfo.
 */
function updateKeepAlive(): void {
  const need = running.size + holds > 0;
  if (need && !keepAlive) {
    keepAlive = setInterval(() => {
      void chrome.runtime.getPlatformInfo();
    }, KEEPALIVE_MS);
  } else if (!need && keepAlive) {
    clearInterval(keepAlive);
    keepAlive = null;
  }
}

export function startRequest(requestId: string, documentId: string, host: string): AbortController {
  const controller = new AbortController();
  running.set(requestId, { controller, documentId, host });
  updateKeepAlive();
  return controller;
}

export function finishRequest(requestId: string): void {
  running.delete(requestId);
  updateKeepAlive();
}

export async function withKeepAlive<T>(fn: () => Promise<T>): Promise<T> {
  holds++;
  updateKeepAlive();
  try {
    return await fn();
  } finally {
    holds--;
    updateKeepAlive();
  }
}

function abortWhere(pred: (r: Running) => boolean, reason: AbortReason): number {
  let n = 0;
  for (const r of running.values()) {
    if (pred(r) && !r.controller.signal.aborted) {
      r.controller.abort(reason);
      n++;
    }
  }
  return n;
}

export const abortDocument = (documentId: string, reason: AbortReason): number =>
  abortWhere((r) => r.documentId === documentId, reason);
export const abortHost = (host: string, reason: AbortReason): number => abortWhere((r) => r.host === host, reason);
export const abortAll = (reason: AbortReason): number => abortWhere(() => true, reason);

export function post(conn: Conn, event: ServerEvent): void {
  try {
    conn.port.postMessage(event);
  } catch {
    // порт уже закрыт — документ ушёл
  }
}
