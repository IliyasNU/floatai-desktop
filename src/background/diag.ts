import type { ErrorCategory, RequestKind } from '../shared/types';
import { DIAG_KINDS, DIAG_MAX_SAMPLES, DIAG_PHASES, type DiagSample, type TokenUsage } from '../shared/diagnostics';
import { withLock } from './mutex';
import { getSettings } from './settingsStore';
import { sessionKV } from './storage';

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

const KEY = 'diagLog';
const LOCK = 'diag-log';
const CATEGORIES = new Set(['ok', 'not_configured', 'permission', 'auth', 'rate_limit', 'timeout', 'network', 'bad_response', 'model', 'provider', 'interrupted', 'aborted']);

const int = (v: unknown, max: number): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(max, Math.round(v)) : undefined;

function cleanUsage(u: TokenUsage | undefined): TokenUsage | undefined {
  if (!u) return undefined;
  const out: TokenUsage = {};
  for (const key of ['prompt', 'completion', 'total', 'cached', 'reasoning'] as const) {
    const v = int(u[key], 1e9);
    if (v !== undefined) out[key] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Keeps only the known numeric and named fields, whatever the caller passed. */
export function cleanSample(raw: Omit<DiagSample, 'at'> & { at?: number }): DiagSample | null {
  if (!(DIAG_PHASES as readonly string[]).includes(raw.phase)) return null;
  const ms = typeof raw.ms === 'number' && Number.isFinite(raw.ms) ? Math.min(600_000, Math.max(0, Math.round(raw.ms * 10) / 10)) : null;
  if (ms === null) return null;
  const sample: DiagSample = { at: int(raw.at, Number.MAX_SAFE_INTEGER) ?? Date.now(), phase: raw.phase, ms };
  if (raw.kind && (DIAG_KINDS as readonly string[]).includes(raw.kind)) sample.kind = raw.kind;
  if (typeof raw.ok === 'boolean') sample.ok = raw.ok;
  if (raw.category && CATEGORIES.has(raw.category)) sample.category = raw.category;
  const count = int(raw.count, 1000);
  if (count !== undefined) sample.count = count;
  const bytes = int(raw.bytes, 1e9);
  if (bytes !== undefined) sample.bytes = bytes;
  const usage = cleanUsage(raw.usage);
  if (usage) sample.usage = usage;
  return sample;
}

/** Adds a sample to the local log, only while the user has diagnostics on. Never throws. */
export async function recordSample(raw: Omit<DiagSample, 'at'>): Promise<void> {
  try {
    if (!(await getSettings()).diagnostics) return;
    const sample = cleanSample(raw);
    if (!sample) return;
    await withLock(LOCK, async () => {
      const kv = sessionKV();
      const list = asSamples((await kv.get(KEY))[KEY]);
      list.push(sample);
      await kv.set({ [KEY]: list.slice(-DIAG_MAX_SAMPLES) });
    });
  } catch {
    // Diagnostics never break a request.
  }
}

const asSamples = (v: unknown): DiagSample[] => (Array.isArray(v) ? v.filter((s): s is DiagSample => !!s && typeof s === 'object') : []);

export async function readSamples(): Promise<DiagSample[]> {
  return asSamples((await sessionKV().get(KEY))[KEY]);
}

export async function clearSamples(): Promise<void> {
  await withLock(LOCK, () => sessionKV().remove(KEY));
}
