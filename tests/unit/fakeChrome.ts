import { createMemoryKV } from '../../src/background/storage';
import type { Conn } from '../../src/background/runtime';
import type { ServerEvent } from '../../src/shared/types';

/** Минимальная подделка chrome.* для логики worker. */
export function installFakeChrome(opts: { permission?: boolean; tabActive?: boolean } = {}) {
  const session = createMemoryKV();
  const local = createMemoryKV();
  const state = { permission: opts.permission ?? true, tabActive: opts.tabActive ?? true };
  const chromeFake = {
    runtime: { id: 'test-extension', getPlatformInfo: async () => ({}), getURL: (p: string) => `chrome-extension://test-extension/${p}` },
    storage: { session, local: Object.assign(local, { setAccessLevel: async () => undefined }) },
    permissions: { contains: async () => state.permission },
    tabs: { get: async (tabId: number) => ({ id: tabId, active: state.tabActive }), query: async () => [] },
    i18n: { getUILanguage: () => 'ru' },
  };
  (globalThis as unknown as { chrome: unknown }).chrome = chromeFake;
  return { session, local, state };
}

export function fakeConn(documentId: string, tabId = 1): Conn & { events: ServerEvent[] } {
  const events: ServerEvent[] = [];
  const port = { postMessage: (m: ServerEvent) => events.push(m) } as unknown as chrome.runtime.Port;
  return { port, tabId, documentId, origin: 'https://example.com', host: 'example.com', visible: true, minimized: false, events };
}

export function lastState(events: ServerEvent[]) {
  const s = [...events].reverse().find((e) => e.type === 'STATE');
  if (!s || s.type !== 'STATE') throw new Error('no STATE event');
  return s.state;
}
