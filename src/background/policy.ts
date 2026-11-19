import type { AutoRecord } from '../shared/types';
import { sessionKV, type KV } from './storage';

export function isExcluded(host: string, exclusions: readonly string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  return exclusions.some((e) => h === e || h.endsWith(`.${e}`));
}

export type UnsupportedReason = 'internal' | 'store' | 'file' | 'excluded' | 'doctype' | 'blocked';

/** Проверка до внедрения: служебные страницы, магазины расширений, локальные файлы, исключения. */
export function precheckUrl(url: string | undefined, exclusions: readonly string[]): UnsupportedReason | null {
  if (!url) return 'internal';
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 'internal';
  }
  if (u.protocol === 'file:') return 'file';
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'internal';
  const host = u.hostname.toLowerCase();
  if (
    host === 'chromewebstore.google.com' ||
    (host === 'chrome.google.com' && u.pathname.startsWith('/webstore')) ||
    host === 'microsoftedge.microsoft.com'
  ) {
    return 'store';
  }
  if (isExcluded(host, exclusions)) return 'excluded';
  return null;
}

export class RateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs = 60_000,
  ) {}

  allow(key: string, now = Date.now()): boolean {
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    return true;
  }

  forget(key: string): void {
    this.hits.delete(key);
  }
}

// Гранты автоотправки: одна запись на документ, все в одном ключе storage.session.
const AUTO_KEY = 'autoRecords';

async function loadAll(kv: KV): Promise<Record<string, AutoRecord>> {
  const r = await kv.get(AUTO_KEY);
  const v = r[AUTO_KEY];
  return v && typeof v === 'object' ? (v as Record<string, AutoRecord>) : {};
}

export async function getAuto(documentId: string, kv: KV = sessionKV()): Promise<AutoRecord | null> {
  return (await loadAll(kv))[documentId] ?? null;
}

export async function setAuto(documentId: string, rec: AutoRecord | null, kv: KV = sessionKV()): Promise<void> {
  const all = await loadAll(kv);
  if (rec) all[documentId] = rec;
  else delete all[documentId];
  await kv.set({ [AUTO_KEY]: all });
}

export async function removeAutoForTab(tabId: number, kv: KV = sessionKV()): Promise<void> {
  const all = await loadAll(kv);
  let changed = false;
  for (const [id, rec] of Object.entries(all)) {
    if (rec.tabId === tabId) {
      delete all[id];
      changed = true;
    }
  }
  if (changed) await kv.set({ [AUTO_KEY]: all });
}

export async function clearAllAuto(kv: KV = sessionKV()): Promise<void> {
  await kv.remove(AUTO_KEY);
}
