import { describe, expect, it } from 'vitest';
import { apiView, configHash, deleteKey, getApiSession, saveApi, setVerified } from '../../src/background/apiConfig';
import { createMemoryKV } from '../../src/background/storage';

const granted = async () => true;
const denied = async () => false;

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
    await setVerified(configHash(s1), { ok: true, message: 'ok', at: 1 }, kv);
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
    const hash = configHash(s);
    await saveApi({ baseUrl: 'https://api.openai.com/v1', model: 'm2' }, kv);
    await setVerified(hash, { ok: true, message: 'ok', at: 1 }, kv);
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
