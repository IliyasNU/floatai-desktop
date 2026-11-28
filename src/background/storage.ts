/** Минимальный интерфейс хранилища — позволяет тестировать логику без chrome.*. */
export interface KV {
  get(keys: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
  /** Chrome 130+: the stored keys without their values. */
  getKeys?(): Promise<string[]>;
}

/** Stored keys. Uses getKeys where the browser has it, so a listing does not copy every value. */
export async function storedKeys(kv: KV): Promise<string[]> {
  if (typeof kv.getKeys === 'function') return kv.getKeys();
  return Object.keys(await kv.get(null));
}

export const sessionKV = (): KV => chrome.storage.session as unknown as KV;
export const localKV = (): KV => chrome.storage.local as unknown as KV;

type AccessArea = { setAccessLevel?: (o: { accessLevel: string }) => Promise<void> };

/** storage.session и так закрыт для content scripts; закрываем явно, а local — там, где браузер это поддерживает. */
export async function restrictStorageAccess(): Promise<void> {
  for (const area of [chrome.storage.session, chrome.storage.local] as unknown[]) {
    const a = area as AccessArea;
    if (typeof a.setAccessLevel !== 'function') continue;
    try {
      await a.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
    } catch {
      // старые версии не поддерживают setAccessLevel для local — дизайн на это не опирается
    }
  }
}

export function createMemoryKV(initial: Record<string, unknown> = {}): KV & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>(Object.entries(initial));
  const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));
  return {
    data,
    async get(keys) {
      const out: Record<string, unknown> = {};
      const list = keys === null ? [...data.keys()] : Array.isArray(keys) ? keys : [keys];
      for (const k of list) if (data.has(k)) out[k] = clone(data.get(k));
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) data.set(k, clone(v));
    },
    async remove(keys) {
      for (const k of Array.isArray(keys) ? keys : [keys]) data.delete(k);
    },
    async getKeys() {
      return [...data.keys()];
    },
  };
}
