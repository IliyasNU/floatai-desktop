import { sessionKV, type KV } from './storage';

/**
 * Tabs where the user loaded FloatAI with its icon or shortcut, for this browser session.
 * In click mode FloatAI loads itself again on their next quiz pages: see `resumeClickMode`.
 */
const KEY = 'clickTabs';

async function loadTabs(kv: KV): Promise<number[]> {
  const value = (await kv.get(KEY))[KEY];
  return Array.isArray(value) ? value.filter((id): id is number => Number.isInteger(id)) : [];
}

export async function isRememberedTab(tabId: number, kv: KV = sessionKV()): Promise<boolean> {
  return (await loadTabs(kv)).includes(tabId);
}

export async function rememberTab(tabId: number, kv: KV = sessionKV()): Promise<void> {
  const tabs = await loadTabs(kv);
  if (!tabs.includes(tabId)) await kv.set({ [KEY]: [...tabs, tabId] });
}

export async function forgetTab(tabId: number, kv: KV = sessionKV()): Promise<void> {
  const tabs = await loadTabs(kv);
  if (tabs.includes(tabId)) await kv.set({ [KEY]: tabs.filter((id) => id !== tabId) });
}
