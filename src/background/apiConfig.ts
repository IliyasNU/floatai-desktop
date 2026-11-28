import { normalizeBaseUrl } from '../shared/baseUrl';
import { hashText } from '../shared/hash';
import type { ApiView } from '../shared/types';
import { localKV, sessionKV, type KV } from './storage';
import { withLock } from './mutex';

const stores = new WeakMap<KV, Promise<KV>>();

/**
 * One lock for every change of the stored API configuration: save, key deletion, the connection test result and the
 * legacy migration. A change reads, decides and writes inside the lock, so no change can write a configuration it read
 * before another change. Network requests never run inside the lock.
 */
export const API_LOCK = 'api-config';

/** Protect persistent credentials before writing them; migrate surviving legacy sessions once. */
function apiStore(): Promise<KV> {
  const local = localKV();
  const pending = stores.get(local);
  if (pending) return pending;
  const ready = withLock(API_LOCK, async () => {
    // Do not persist credentials if the browser cannot restrict content-script access.
    await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
    const { api } = await local.get('api');
    const session = sessionKV();
    const { api: legacy } = await session.get('api');
    if (!isApiSession(api) && isApiSession(legacy)) await local.set({ api: { ...legacy, revision: revisionOf(legacy) } });
    // Local configuration wins, including an explicitly deleted key.
    await session.remove('api');
    return local;
  });
  stores.set(local, ready);
  void ready.catch(() => stores.delete(local));
  return ready;
}

/**
 * Доверенная конфигурация API (storage.local, только доверенные контексты).
 * Endpoint и ключ для запросов берутся только отсюда; ключ привязан к Base URL.
 */
export interface ApiSession {
  baseUrl: string;
  origin: string;
  host: string;
  endpoint: string;
  permissionPattern: string;
  model: string;
  apiKey: string;
  /**
   * Grows by one with every change of the endpoint, model or key. A connection test result is stored only for the
   * revision it tested. Configurations saved before this field existed read as revision 0.
   */
  revision?: number;
  verified: { ok: boolean; message: string; at: number; configHash: string; revision?: number } | null;
}

/** The configuration a connection test checks: its revision and what it sends. Holds no key. */
export interface ConfigStamp {
  revision: number;
  hash: string;
}

export const revisionOf = (s: Pick<ApiSession, 'revision'>): number =>
  typeof s.revision === 'number' && Number.isSafeInteger(s.revision) && s.revision >= 0 ? s.revision : 0;

export function stampOf(s: ApiSession): ConfigStamp {
  return { revision: revisionOf(s), hash: configHash(s) };
}

/** Whether a stored test result belongs to this configuration. */
export function verifiedFor(s: ApiSession): ApiSession['verified'] {
  const v = s.verified;
  if (!v || v.configHash !== configHash(s)) return null;
  return v.revision === undefined || v.revision === revisionOf(s) ? v : null;
}

function isApiSession(v: unknown): v is ApiSession {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return ['baseUrl', 'origin', 'host', 'endpoint', 'permissionPattern', 'model', 'apiKey'].every((k) => typeof o[k] === 'string');
}

export async function getApiSession(kv?: KV): Promise<ApiSession | null> {
  kv ??= await apiStore();
  const { api } = await kv.get('api');
  return isApiSession(api) ? api : null;
}

export function configHash(s: Pick<ApiSession, 'endpoint' | 'model' | 'apiKey'>): string {
  return hashText(`${s.endpoint}\n${s.model}\n${hashText(s.apiKey)}`);
}

export interface SaveApiInput {
  baseUrl: string;
  model: string;
  apiKey?: string;
}

export type SaveApiResult =
  | { ok: true; session: ApiSession; keyDropped: boolean; oldPattern: string | null; changed: boolean; hadConfig: boolean }
  | { ok: false; error: string };

export async function saveApi(input: SaveApiInput, kv?: KV): Promise<SaveApiResult> {
  const norm = normalizeBaseUrl(input.baseUrl);
  if (!norm.ok) return { ok: false, error: norm.error };
  const model = input.model.trim();
  if (!model) return { ok: false, error: 'Укажите модель' };
  const store = kv ?? (await apiStore());
  return withLock(API_LOCK, async () => {
    const cur = await getApiSession(store);
    const newKey = (input.apiKey ?? '').trim();
    const sameBase = cur?.baseUrl === norm.baseUrl;
    // Смена адреса удаляет прежний ключ: он мог предназначаться другому провайдеру.
    const apiKey = newKey || (sameBase && cur ? cur.apiKey : '');
    const keyDropped = !!cur?.apiKey && !sameBase && !newKey;
    const oldPattern = cur && cur.permissionPattern !== norm.permissionPattern ? cur.permissionPattern : null;
    const next: ApiSession = {
      baseUrl: norm.baseUrl,
      origin: norm.origin,
      host: norm.host,
      endpoint: norm.endpoint,
      permissionPattern: norm.permissionPattern,
      model,
      apiKey,
      revision: cur ? revisionOf(cur) : 0,
      verified: null,
    };
    const changed = !cur || configHash(cur) !== configHash(next);
    if (changed && cur) next.revision = revisionOf(cur) + 1;
    if (!changed && cur) next.verified = verifiedFor(cur);
    await store.set({ api: next });
    return { ok: true as const, session: next, keyDropped, oldPattern, changed, hadConfig: !!cur };
  });
}

export async function deleteKey(kv?: KV): Promise<void> {
  const store = kv ?? (await apiStore());
  await withLock(API_LOCK, async () => {
    const cur = await getApiSession(store);
    if (cur) await store.set({ api: { ...cur, apiKey: '', verified: null, revision: revisionOf(cur) + (cur.apiKey ? 1 : 0) } });
  });
}

/**
 * Stores a connection test result, but only if the configuration is still the revision the test checked. Returns false
 * and writes nothing if the configuration changed meanwhile, so a late result never restores a deleted key or replaces
 * newer settings.
 */
export async function setVerified(
  stamp: ConfigStamp,
  verified: { ok: boolean; message: string; at: number },
  kv?: KV,
): Promise<boolean> {
  const store = kv ?? (await apiStore());
  return withLock(API_LOCK, async () => {
    const cur = await getApiSession(store);
    if (!cur || revisionOf(cur) !== stamp.revision || configHash(cur) !== stamp.hash) return false;
    await store.set({ api: { ...cur, verified: { ...verified, configHash: stamp.hash, revision: stamp.revision } } });
    return true;
  });
}

export async function hasPermission(pattern: string): Promise<boolean> {
  try {
    return await chrome.permissions.contains({ origins: [pattern] });
  } catch {
    return false;
  }
}

export async function apiView(session: ApiSession | null, permission?: (p: string) => Promise<boolean>): Promise<ApiView> {
  if (!session) return { ready: false, reason: 'no_config', host: null };
  if (!session.model) return { ready: false, reason: 'no_model', host: session.host };
  if (!session.apiKey) return { ready: false, reason: 'no_key', host: session.host };
  const granted = await (permission ?? hasPermission)(session.permissionPattern);
  if (!granted) return { ready: false, reason: 'no_permission', host: session.host };
  return { ready: true, host: session.host };
}

export function notReadyText(view: ApiView): string {
  switch (view.reason) {
    case 'no_model':
      return 'Не указана модель — откройте настройки';
    case 'no_key':
      return 'Введите ключ API в настройках: он сохранится в этом профиле браузера';
    case 'no_permission':
      return `Нет разрешения на доступ к ${view.host ?? 'провайдеру'} — откройте настройки`;
    default:
      return 'API не настроен — откройте настройки';
  }
}
