import type { ErrorCategory, RequestKind } from '../shared/types';

/**
 * Диагностика без содержимого: только типизированные поля.
 * Ключ, цитаты, ответы, URL страниц, тексты ошибок провайдера и хеши сюда не попадают.
 */
export interface DiagEvent {
  event: 'request' | 'late_drop' | 'recover' | 'inject_error' | 'port_reject' | 'auto_pause' | 'invalid_command';
  category?: ErrorCategory | 'ok';
  status?: number;
  durationMs?: number;
  length?: number;
  kind?: RequestKind;
  count?: number;
}

export function diag(e: DiagEvent): void {
  if (__FLOATAI_TEST__) console.info('[FloatAI]', JSON.stringify(e));
}
