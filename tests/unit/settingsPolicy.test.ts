import { describe, expect, it } from 'vitest';
import { defaultSettings, getSettings, normalizeHost, sanitizeSettings, saveSettings, saveUiPrefs, getUiPrefs } from '../../src/background/settingsStore';
import { isExcluded, precheckUrl, RateLimiter, getAuto, setAuto, removeAutoForTab } from '../../src/background/policy';
import { createMemoryKV } from '../../src/background/storage';
import { SettingsPatchSchema } from '../../src/shared/messages';

describe('настройки', () => {
  it('значения по умолчанию', () => {
    const s = defaultSettings('ru-RU');
    expect(s).toMatchObject({ timeoutSec: 60, maxSelectionChars: 10000, template: 'explain', autoDelayMs: 2000, translateLang: 'русский', model: '' });
    expect(defaultSettings('en-US').translateLang).toBe('английский');
  });

  it('зажимает числа и отбрасывает неизвестные значения', () => {
    const base = defaultSettings('ru');
    const s = sanitizeSettings(
      { timeoutSec: 999, maxSelectionChars: 5, template: 'evil', autoDelayMs: 1234, translateLang: 'klingon', exclusions: ['Example.COM', 'bad host!', 42] },
      base,
    );
    expect(s.timeoutSec).toBe(180);
    expect(s.maxSelectionChars).toBe(500);
    expect(s.template).toBe('explain');
    expect(s.autoDelayMs).toBe(2000);
    expect(s.translateLang).toBe('русский');
    expect(s.exclusions).toEqual(['example.com']);
  });

  it('сохраняет и читает из хранилища', async () => {
    const kv = createMemoryKV();
    await saveSettings({ autoDelayMs: 500, template: 'summary' }, kv);
    expect(await getSettings(kv)).toMatchObject({ autoDelayMs: 500, template: 'summary' });
  });

  describe('answer trigger', () => {
    // Settings as an earlier version saved them, before the answer trigger existed.
    const saved = {
      baseUrl: 'https://api.example.com/v1',
      model: 'gpt-test',
      systemPrompt: 'Answer briefly',
      timeoutSec: 90,
      maxSelectionChars: 4000,
      template: 'translate',
      customInstruction: 'Find mistakes',
      translateLang: 'немецкий',
      autoDelayMs: 5000,
      exclusions: ['bank.example.com'],
    };

    it('defaults to the shortcut on a selection', () => {
      expect(defaultSettings('ru').answerTrigger).toBe('selection');
    });

    it('reads settings from an earlier version as selection and keeps every saved value', async () => {
      const kv = createMemoryKV({ settings: saved });
      expect(await getSettings(kv)).toEqual({ ...saved, answerTrigger: 'selection' });
    });

    it.each([['hover'], [42], [null], ['']])('reads an unknown trigger %j as selection', async (answerTrigger) => {
      const kv = createMemoryKV({ settings: { ...saved, answerTrigger } });
      expect((await getSettings(kv)).answerTrigger).toBe('selection');
    });

    it('saves click without dropping the other settings', async () => {
      const kv = createMemoryKV({ settings: saved, ui: { opacity: 80, geometry: null } });
      await saveSettings({ answerTrigger: 'click' }, kv);
      expect(await getSettings(kv)).toEqual({ ...saved, answerTrigger: 'click' });
      expect(await getUiPrefs(kv)).toEqual({ opacity: 80, geometry: null });
    });

    it('keeps the trigger when other settings are saved or the patch is invalid', async () => {
      const kv = createMemoryKV({ settings: { ...saved, answerTrigger: 'click' } });
      await saveSettings({ autoDelayMs: 500, template: 'summary' }, kv);
      expect(await getSettings(kv)).toMatchObject({ answerTrigger: 'click', autoDelayMs: 500, template: 'summary' });
      await saveSettings({ answerTrigger: 'hover' as never }, kv);
      expect((await getSettings(kv)).answerTrigger).toBe('click');
    });

    it('accepts only the known triggers from the settings page', () => {
      expect(SettingsPatchSchema.safeParse({ answerTrigger: 'selection' }).success).toBe(true);
      expect(SettingsPatchSchema.safeParse({ answerTrigger: 'click' }).success).toBe(true);
      expect(SettingsPatchSchema.safeParse({ answerTrigger: 'hover' }).success).toBe(false);
    });
  });

  it('геометрия и прозрачность переживают перезапуск и проверяются', async () => {
    const kv = createMemoryKV();
    expect(await getUiPrefs(kv)).toEqual({ geometry: null, opacity: 65 });
    await saveUiPrefs({ opacity: 5, geometry: { ax: 'r', ay: 't', dx: 16, dy: 16, width: 400, height: 520 } }, kv);
    expect(await getUiPrefs(kv)).toEqual({ opacity: 20, geometry: { ax: 'r', ay: 't', dx: 16, dy: 16, width: 400, height: 520 } });
  });

  it.each([
    ['https://News.Example.com/path?q=1', 'news.example.com'],
    ['*.example.com', 'example.com'],
    ['example.com:8080', 'example.com'],
    ['пример.рф', 'xn--e1afmkfd.xn--p1ai'],
    ['localhost', 'localhost'],
    ['nodot', null],
    ['', null],
  ])('normalizeHost(%j) = %j', (input, expected) => {
    expect(normalizeHost(input)).toBe(expected);
  });
});

describe('политика сайтов', () => {
  it('исключение действует на поддомены', () => {
    expect(isExcluded('bank.example.com', ['example.com'])).toBe(true);
    expect(isExcluded('example.com', ['example.com'])).toBe(true);
    expect(isExcluded('notexample.com', ['example.com'])).toBe(false);
  });

  it.each([
    [undefined, 'internal'],
    ['chrome://settings', 'internal'],
    ['edge://extensions', 'internal'],
    ['about:blank', 'internal'],
    ['file:///C:/a.html', 'file'],
    ['https://chromewebstore.google.com/detail/x', 'store'],
    ['https://chrome.google.com/webstore/category', 'store'],
    ['https://microsoftedge.microsoft.com/addons/detail/x', 'store'],
    ['https://bank.example.com/', 'excluded'],
    ['https://en.wikipedia.org/wiki/Test', null],
  ])('precheckUrl(%j) = %j', (url, expected) => {
    expect(precheckUrl(url, ['example.com'])).toBe(expected);
  });

  it('RateLimiter: окно в 60 секунд', () => {
    const rl = new RateLimiter(2);
    expect(rl.allow('d', 0)).toBe(true);
    expect(rl.allow('d', 1)).toBe(true);
    expect(rl.allow('d', 2)).toBe(false);
    expect(rl.allow('d', 60_001)).toBe(true);
  });

  it('грант автоотправки привязан к документу и снимается при закрытии вкладки', async () => {
    const kv = createMemoryKV();
    await setAuto('doc-a', { enabled: true, paused: false, tabId: 1 }, kv);
    await setAuto('doc-b', { enabled: true, paused: true, tabId: 2 }, kv);
    expect(await getAuto('doc-a', kv)).toMatchObject({ enabled: true });
    await removeAutoForTab(1, kv);
    expect(await getAuto('doc-a', kv)).toBeNull();
    expect(await getAuto('doc-b', kv)).toMatchObject({ paused: true });
  });
});
