import { describe, expect, it, vi } from 'vitest';
import { apiView, deleteKey, getApiSession, saveApi, setVerified, stampOf } from '../../src/background/apiConfig';
import { createMemoryKV } from '../../src/background/storage';
import { installFakeChrome } from './fakeChrome';

const granted = async () => true;
const denied = async () => false;

describe('persistent API credentials', () => {
  const input = { baseUrl: 'https://api.openai.com/v1', model: 'm1', apiKey: 'test-persistent-key' };

  it('keeps the key after session storage is cleared and the worker is restarted', async () => {
    const { local, session } = installFakeChrome();
    const protect = vi.spyOn(chrome.storage.local, 'setAccessLevel');
    await saveApi(input);
    expect(protect).toHaveBeenCalledWith({ accessLevel: 'TRUSTED_CONTEXTS' });
    expect((await session.get('api')).api).toBeUndefined();
    expect((await local.get('api')).api).toMatchObject({ apiKey: input.apiKey });
    session.data.clear();
    vi.resetModules();
    const restarted = await import('../../src/background/apiConfig');
    expect(await apiView(await restarted.getApiSession(), granted)).toEqual({ ready: true, host: 'api.openai.com' });
    expect((await restarted.getApiSession())?.apiKey).toBe(input.apiKey);
    await restarted.deleteKey();
    vi.resetModules();
    expect((await (await import('../../src/background/apiConfig')).getApiSession())?.apiKey).toBe('');
  });

  it('migrates a surviving old session and removes its copy', async () => {
    const { local, session } = installFakeChrome();
    await saveApi(input, session);
    expect((await getApiSession())?.apiKey).toBe(input.apiKey);
    expect((await local.get('api')).api).toMatchObject({ apiKey: input.apiKey });
    expect((await session.get('api')).api).toBeUndefined();
  });

  it('does not restore an old session key over a deleted persistent key', async () => {
    const { local, session } = installFakeChrome();
    await saveApi(input, session);
    await saveApi(input, local);
    await deleteKey(local);
    expect((await getApiSession())?.apiKey).toBe('');
    expect((await session.get('api')).api).toBeUndefined();
  });

  it('does not persist a key when storage access cannot be restricted', async () => {
    const { local } = installFakeChrome();
    vi.spyOn(chrome.storage.local, 'setAccessLevel').mockRejectedValueOnce(new Error('denied'));
    await expect(saveApi(input)).rejects.toThrow('denied');
    expect((await local.get('api')).api).toBeUndefined();
    await saveApi(input); // A transient failure can be retried.
    expect((await getApiSession())?.apiKey).toBe(input.apiKey);
  });
});

describe('доверенная конфигурация API', () => {
  it('ключ привязан к Base URL: смена адреса без нового ключа удаляет ключ', async () => {
    const kv = createMemoryKV();
    const first = await saveApi({ baseUrl: 'https://api.openai.com/v1', model: 'm1', apiKey: 'sk-aaaaaaaa' }, kv);
    expect(first.ok && first.session.apiKey).toBe('sk-aaaaaaaa');

    const moved = await saveApi({ baseUrl: 'https://openrouter.ai/api/v1', model: 'm1' }, kv);
    expect(moved.ok && moved.keyDropped).toBe(true);
    expect(moved.ok && moved.session.apiKey).toBe('');
    expect(moved.ok && moved.oldPattern).toBe('https://api.openai.com/*');
  });

  it('тот же адрес без нового ключа сохраняет ключ; смена модели сбрасывает статус проверки', async () => {
    const kv = createMemoryKV();
    await saveApi({ baseUrl: 'https://api.openai.com/v1', model: 'm1', apiKey: 'sk-aaaaaaaa' }, kv);
    const s1 = await getApiSession(kv);
    if (!s1) throw new Error('no session');
    expect(await setVerified(stampOf(s1), { ok: true, message: 'ok', at: 1 }, kv)).toBe(true);
    expect((await getApiSession(kv))?.verified?.ok).toBe(true);

    const same = await saveApi({ baseUrl: 'https://api.openai.com/v1/', model: 'm1' }, kv);
    expect(same.ok && same.changed).toBe(false);
    expect((await getApiSession(kv))?.verified?.ok).toBe(true);

    const other = await saveApi({ baseUrl: 'https://api.openai.com/v1', model: 'm2' }, kv);
    expect(other.ok && other.session.apiKey).toBe('sk-aaaaaaaa');
    expect((await getApiSession(kv))?.verified).toBeNull();
  });

  it('устаревший результат проверки не записывается', async () => {
    const kv = createMemoryKV();
    await saveApi({ baseUrl: 'https://api.openai.com/v1', model: 'm1', apiKey: 'sk-aaaaaaaa' }, kv);
    const s = await getApiSession(kv);
    if (!s) throw new Error('no session');
    const stamp = stampOf(s);
    await saveApi({ baseUrl: 'https://api.openai.com/v1', model: 'm2' }, kv);
    expect(await setVerified(stamp, { ok: true, message: 'ok', at: 1 }, kv)).toBe(false);
    expect((await getApiSession(kv))?.verified).toBeNull();
  });

  it('проверяет адрес и модель', async () => {
    const kv = createMemoryKV();
    expect(await saveApi({ baseUrl: 'http://api.openai.com/v1', model: 'm' }, kv)).toMatchObject({ ok: false });
    expect(await saveApi({ baseUrl: 'https://api.openai.com/v1', model: '  ' }, kv)).toEqual({ ok: false, error: 'Укажите модель' });
  });

  it('готовность: конфигурация → модель → ключ → разрешение', async () => {
    const kv = createMemoryKV();
    expect(await apiView(null, granted)).toEqual({ ready: false, reason: 'no_config', host: null });
    await saveApi({ baseUrl: 'https://api.openai.com/v1', model: 'm1' }, kv);
    expect(await apiView(await getApiSession(kv), granted)).toMatchObject({ ready: false, reason: 'no_key' });
    await saveApi({ baseUrl: 'https://api.openai.com/v1', model: 'm1', apiKey: 'sk-aaaaaaaa' }, kv);
    expect(await apiView(await getApiSession(kv), denied)).toMatchObject({ ready: false, reason: 'no_permission', host: 'api.openai.com' });
    expect(await apiView(await getApiSession(kv), granted)).toEqual({ ready: true, host: 'api.openai.com' });
    await deleteKey(kv);
    expect((await getApiSession(kv))?.apiKey).toBe('');
  });
});
