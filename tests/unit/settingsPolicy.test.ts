import { describe, expect, it } from 'vitest';
import { defaultSettings, getSettings, normalizeHost, sanitizeSettings, saveSettings, saveUiPrefs, getUiPrefs } from '../../src/background/settingsStore';
import { isExcluded, precheckUrl, RateLimiter, getAuto, setAuto, removeAutoForTab } from '../../src/background/policy';
import { createMemoryKV } from '../../src/background/storage';
import { SettingsPatchSchema } from '../../src/shared/messages';
import { COURSE_CONTEXT_MAX } from '../../src/shared/constants';
import { DEFAULT_SYSTEM_PROMPT } from '../../src/shared/templates';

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

    it('defaults to click and automatic startup', () => {
      expect(defaultSettings('ru')).toMatchObject({ answerTrigger: 'click', autoStart: true });
    });

    it('reads settings from an earlier version with the new defaults and keeps every saved value', async () => {
      const kv = createMemoryKV({ settings: saved });
      expect(await getSettings(kv)).toEqual({ ...saved, answerTrigger: 'click', courseContext: '', autoStart: true, answerPolicy: 'best_effort', diagnostics: false });
    });

    it.each([['hover'], [42], [null], ['']])('reads an unknown trigger %j as click', async (answerTrigger) => {
      const kv = createMemoryKV({ settings: { ...saved, answerTrigger } });
      expect((await getSettings(kv)).answerTrigger).toBe('click');
    });

    it('preserves an explicit disabled auto-start and selection mode', async () => {
      const kv = createMemoryKV({ settings: { ...saved, answerTrigger: 'selection', autoStart: false } });
      expect(await getSettings(kv)).toMatchObject({ answerTrigger: 'selection', autoStart: false });
    });

    it('saves click without dropping the other settings', async () => {
      const kv = createMemoryKV({ settings: saved, ui: { opacity: 80, geometry: null } });
      await saveSettings({ answerTrigger: 'click' }, kv);
      expect(await getSettings(kv)).toEqual({ ...saved, answerTrigger: 'click', courseContext: '', autoStart: true, answerPolicy: 'best_effort', diagnostics: false });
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

describe('system instruction and course context', () => {
  const legacy = 'Ты помогаешь читать сложные тексты. Отвечай по-русски, если в задании не указан другой язык. ' +
    'Пиши ясно и по существу, без вступлений, коротко поясняй термины. ' +
    'Не добавляй фактов, которых нет во фрагменте; если смысл неясен, так и скажи.';

  it('reads the default saved by an earlier version as the current default', async () => {
    const kv = createMemoryKV({ settings: { ...defaultSettings('ru'), systemPrompt: legacy } });
    const settings = await getSettings(kv);
    expect(settings.systemPrompt).toBe(DEFAULT_SYSTEM_PROMPT);
    expect(settings.systemPrompt).not.toBe(legacy);
  });

  it('keeps an instruction the user wrote, even one that limits the model to the fragment', async () => {
    const own = `${legacy} Отвечай одним предложением.`;
    const kv = createMemoryKV({ settings: { ...defaultSettings('ru'), systemPrompt: own } });
    expect((await getSettings(kv)).systemPrompt).toBe(own);
    await saveSettings({ template: 'summary' }, kv);
    expect((await getSettings(kv)).systemPrompt).toBe(own);
  });

  it('stores the course context locally, clips it to the limit, and clears it', async () => {
    const kv = createMemoryKV();
    expect((await getSettings(kv)).courseContext).toBe('');
    await saveSettings({ courseContext: 'Category A: copying. Category B: self-plagiarism.' }, kv);
    expect((await getSettings(kv)).courseContext).toBe('Category A: copying. Category B: self-plagiarism.');
    await saveSettings({ template: 'analyze' }, kv);
    expect((await getSettings(kv)).courseContext).toBe('Category A: copying. Category B: self-plagiarism.');
    expect(sanitizeSettings({ courseContext: 'x'.repeat(COURSE_CONTEXT_MAX + 50) }, defaultSettings('ru')).courseContext).toHaveLength(COURSE_CONTEXT_MAX);
    expect(sanitizeSettings({ courseContext: 42 }, defaultSettings('ru')).courseContext).toBe('');
    await saveSettings({ courseContext: '' }, kv);
    expect((await getSettings(kv)).courseContext).toBe('');
  });

  it('accepts course context from the settings page only within the limit', () => {
    expect(SettingsPatchSchema.safeParse({ courseContext: 'ok' }).success).toBe(true);
    expect(SettingsPatchSchema.safeParse({ courseContext: 'x'.repeat(COURSE_CONTEXT_MAX + 1) }).success).toBe(false);
  });
});


it('migrates answer policy, preserves an explicit strict choice and rejects unknown patches', async () => {
  const kv = createMemoryKV({ settings: { model: 'saved-model' } });
  expect((await getSettings(kv)).answerPolicy).toBe('best_effort');
  await saveSettings({ answerPolicy: 'strict' }, kv);
  await saveSettings({ timeoutSec: 45 }, kv);
  expect((await getSettings(kv)).answerPolicy).toBe('strict');
  expect(SettingsPatchSchema.safeParse({ answerPolicy: 'always_correct' }).success).toBe(false);
  await saveSettings({ answerPolicy: 'best_effort' }, kv);
  expect((await getSettings(kv)).answerPolicy).toBe('best_effort');
});
