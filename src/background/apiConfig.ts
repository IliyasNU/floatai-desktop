import { normalizeBaseUrl } from '../shared/baseUrl';
import { hashText } from '../shared/hash';
import type { ApiView } from '../shared/types';
import { localKV, sessionKV, type KV } from './storage';
import { withLock } from './mutex';

const stores = new WeakMap<KV, Promise<KV>>();

/** Protect persistent credentials before writing them; migrate surviving legacy sessions once. */
function apiStore(): Promise<KV> {
  const local = localKV();
  const pending = stores.get(local);
  if (pending) return pending;
  const ready = withLock('api-storage', async () => {
    // Do not persist credentials if the browser cannot restrict content-script access.
    await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
    const { api } = await local.get('api');
    const session = sessionKV();
    const { api: legacy } = await session.get('api');
    if (!isApiSession(api) && isApiSession(legacy)) await local.set({ api: legacy });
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
  verified: { ok: boolean; message: string; at: number; configHash: string } | null;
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
  | { ok: true; session: ApiSession; keyDropped: boolean; oldPattern: string | null; changed: boolean }
  | { ok: false; error: string };

export async function saveApi(input: SaveApiInput, kv?: KV): Promise<SaveApiResult> {
  kv ??= await apiStore();
  const norm = normalizeBaseUrl(input.baseUrl);
  if (!norm.ok) return { ok: false, error: norm.error };
  const model = input.model.trim();
  if (!model) return { ok: false, error: 'Укажите модель' };
  const cur = await getApiSession(kv);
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
    verified: null,
  };
  const changed = !cur || configHash(cur) !== configHash(next);
  if (!changed && cur?.verified) next.verified = cur.verified;
  await kv.set({ api: next });
  return { ok: true, session: next, keyDropped, oldPattern, changed };
}

export async function deleteKey(kv?: KV): Promise<void> {
  kv ??= await apiStore();
  const cur = await getApiSession(kv);
  if (cur) await kv.set({ api: { ...cur, apiKey: '', verified: null } });
}

export async function setVerified(
  forHash: string,
  verified: { ok: boolean; message: string; at: number },
  kv?: KV,
): Promise<void> {
  kv ??= await apiStore();
  const cur = await getApiSession(kv);
  if (!cur || configHash(cur) !== forHash) return; // конфигурация успела измениться — статус устарел
  await kv.set({ api: { ...cur, verified: { ...verified, configHash: forHash } } });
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
