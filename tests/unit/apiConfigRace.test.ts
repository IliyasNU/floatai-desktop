import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getApiSession, saveApi } from '../../src/background/apiConfig';
import { handleOptions } from '../../src/background/optionsHandlers';
import type { KV } from '../../src/background/storage';
import { installFakeChrome } from './fakeChrome';
import { drain, gate, heldFetch } from './gate';

const okResponse = (content: string) =>
  new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] }), { status: 200 });

const BASE = 'https://api.example.com/v1';
const KEY = 'sk-race-key-000111';
let local: ReturnType<typeof gate>;

beforeEach(async () => {
  const fake = installFakeChrome();
  local = gate(fake.local as unknown as KV);
  (chrome.storage as unknown as { local: KV }).local = local;
  await saveApi({ baseUrl: BASE, model: 'm1', apiKey: KEY });
});

afterEach(() => vi.unstubAllGlobals());

/** The connection test writes its result: a `set` of `api` with a verified status. */
const verifiedWrite = (items: unknown): boolean =>
  !!items && typeof items === 'object' && 'api' in items && !!(items as { api: { verified?: unknown } }).api?.verified;

describe('API configuration changes are serialized', () => {
  it('a key deleted while the connection test writes its result stays deleted', async () => {
    const provider = heldFetch();
    vi.stubGlobal('fetch', provider.fetch);
    const hold = local.holdNext('set', verifiedWrite);
    const testing = handleOptions({ type: 'OPT_TEST' });
    await provider.started;
    provider.reply(okResponse('OK'));
    await hold.reached; // the test has read the configuration and is about to write it back
    const deleting = handleOptions({ type: 'OPT_DELETE_KEY' });
    await Promise.race([deleting, drain()]);
    hold.release();
    await Promise.all([testing, deleting]);
    const session = await getApiSession();
    expect(session?.apiKey).toBe('');
    expect(session?.verified).toBeNull();
    expect(JSON.stringify(await testing)).not.toContain(KEY);
  });

  it('a model saved while the connection test writes its result is kept, and the old result is not shown for it', async () => {
    const provider = heldFetch();
    vi.stubGlobal('fetch', provider.fetch);
    const hold = local.holdNext('set', verifiedWrite);
    const testing = handleOptions({ type: 'OPT_TEST' });
    await provider.started;
    provider.reply(okResponse('OK'));
    await hold.reached;
    const saving = handleOptions({ type: 'OPT_SAVE_API', baseUrl: BASE, model: 'm2' });
    await Promise.race([saving, drain()]);
    hold.release();
    await Promise.all([testing, saving]);
    const session = await getApiSession();
    expect(session?.model).toBe('m2');
    expect(session?.apiKey).toBe(KEY);
    expect(session?.verified).toBeNull();
    expect((await handleOptions({ type: 'OPT_GET' })).view?.api.verified).toBeNull();
  });

  it('a connection test that finishes after a save reports that the settings changed and stores nothing', async () => {
    const provider = heldFetch();
    vi.stubGlobal('fetch', provider.fetch);
    const testing = handleOptions({ type: 'OPT_TEST' });
    await provider.started;
    await handleOptions({ type: 'OPT_SAVE_API', baseUrl: BASE, model: 'm2' });
    await handleOptions({ type: 'OPT_SAVE_API', baseUrl: BASE, model: 'm1' }); // the same values again, a newer revision
    provider.reply(okResponse('OK'));
    const result = await testing;
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.error).toMatch(/изменились/);
    expect((await getApiSession())?.verified).toBeNull();
  });

  it('a connection test that finishes after the key was deleted never restores it', async () => {
    const provider = heldFetch();
    vi.stubGlobal('fetch', provider.fetch);
    const testing = handleOptions({ type: 'OPT_TEST' });
    await provider.started;
    await handleOptions({ type: 'OPT_DELETE_KEY' });
    provider.reply(okResponse('OK'));
    await testing;
    expect((await getApiSession())?.apiKey).toBe('');
  });

  it('two saves sent at once both take effect in order', async () => {
    const [first, second] = await Promise.all([
      handleOptions({ type: 'OPT_SAVE_API', baseUrl: BASE, model: 'm1', apiKey: 'sk-new-key-222333' }),
      handleOptions({ type: 'OPT_SAVE_API', baseUrl: BASE, model: 'm2' }),
    ]);
    expect(first.ok && second.ok).toBe(true);
    const session = await getApiSession();
    expect(session?.model).toBe('m2');
    expect(session?.apiKey).toBe('sk-new-key-222333');
  });

  it('a save and a delete sent at once never leave a deleted key behind a newer save', async () => {
    await Promise.all([
      handleOptions({ type: 'OPT_DELETE_KEY' }),
      handleOptions({ type: 'OPT_SAVE_API', baseUrl: BASE, model: 'm3' }),
    ]);
    const session = await getApiSession();
    expect(session?.model).toBe('m3');
    expect(session?.apiKey).toBe('');
  });
});
