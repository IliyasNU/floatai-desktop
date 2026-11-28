import type { ErrorCategory } from './types';

/**
 * Local performance diagnostics. Off by default; the user turns them on in settings. Samples hold numbers and fixed
 * names only: never a key, a header, question or answer text, image data or a page address. Nothing leaves the
 * browser. Token counts are the provider's own `usage` numbers when it sends them; FloatAI computes no prices.
 */
export const DIAG_PHASES = ['extract', 'encode', 'request', 'validate', 'apply', 'storage'] as const;
export type DiagPhase = (typeof DIAG_PHASES)[number];

/** Which path a sample belongs to: a question adapter, a reading request, or a follow-up. */
export const DIAG_KINDS = [
  'field', 'choice', 'highlight', 'match', 'imageDrop', 'select', 'gapselect', 'unit', 'essay', 'cloze', 'ordering', 'markers',
  'manual', 'auto', 'followup',
] as const;
export type DiagKind = (typeof DIAG_KINDS)[number];

/** The provider's token counts, when it reports them. Unknown or missing fields stay undefined. */
export interface TokenUsage {
  prompt?: number;
  completion?: number;
  total?: number;
  cached?: number;
  reasoning?: number;
}

export interface DiagSample {
  at: number;
  phase: DiagPhase;
  ms: number;
  kind?: DiagKind;
  ok?: boolean;
  /** request: the outcome. */
  category?: ErrorCategory | 'ok';
  /** encode: images; storage: written records. */
  count?: number;
  /** encode: image data; storage: the record. */
  bytes?: number;
  usage?: TokenUsage;
}

export const DIAG_MAX_SAMPLES = 300;

export interface PhaseSummary {
  phase: DiagPhase;
  count: number;
  medianMs: number;
  p90Ms: number;
  maxMs: number;
}

const quantile = (sorted: number[], q: number): number =>
  sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0 : 0;
const round = (n: number): number => Math.round(n * 10) / 10;

export function summarize(samples: readonly DiagSample[]): { phases: PhaseSummary[]; tokens: Required<Omit<TokenUsage, 'total'>> & { requests: number } } {
  const phases = DIAG_PHASES.map((phase) => {
    const ms = samples.filter((s) => s.phase === phase).map((s) => s.ms).sort((a, b) => a - b);
    return { phase, count: ms.length, medianMs: round(quantile(ms, 0.5)), p90Ms: round(quantile(ms, 0.9)), maxMs: round(ms.at(-1) ?? 0) };
  });
  const tokens = { prompt: 0, completion: 0, cached: 0, reasoning: 0, requests: 0 };
  for (const s of samples) {
    if (s.phase !== 'request' || !s.usage) continue;
    tokens.requests++;
    tokens.prompt += s.usage.prompt ?? 0;
    tokens.completion += s.usage.completion ?? 0;
    tokens.cached += s.usage.cached ?? 0;
    tokens.reasoning += s.usage.reasoning ?? 0;
  }
  return { phases, tokens };
}

const count = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v < 1e9 ? v : undefined;

/** Reads the `usage` object of a Chat Completions reply. Tolerates missing, extra and unknown fields. */
export function readUsage(raw: unknown): TokenUsage | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const u = raw as Record<string, unknown>;
  const details = (v: unknown, key: string): number | undefined =>
    v && typeof v === 'object' ? count((v as Record<string, unknown>)[key]) : undefined;
  const usage: TokenUsage = {
    prompt: count(u.prompt_tokens) ?? count(u.input_tokens),
    completion: count(u.completion_tokens) ?? count(u.output_tokens),
    total: count(u.total_tokens),
    cached: details(u.prompt_tokens_details, 'cached_tokens'),
    reasoning: details(u.completion_tokens_details, 'reasoning_tokens'),
  };
  const known = Object.fromEntries(Object.entries(usage).filter(([, v]) => v !== undefined)) as TokenUsage;
  return Object.keys(known).length ? known : undefined;
}
