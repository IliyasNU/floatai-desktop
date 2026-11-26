import { describe, expect, it } from 'vitest';
import { clampRect, clampResize, resolveGeometry, toStored, WIN } from '../../src/shared/geometry';
import { buildManifest } from '../../src/manifest';
import { ClientCommandSchema, OptionsCommandSchema } from '../../src/shared/messages';
import { buildQuoteMessage, languageFromLocale } from '../../src/shared/templates';

describe('геометрия окна', () => {
  it('по умолчанию — правый верхний угол', () => {
    expect(resolveGeometry(null, 1280, 800)).toEqual({ left: 1280 - 400 - 16, top: 16, width: 400, height: 520, compact: false });
  });

  it('после уменьшения viewport окно целиком на экране, заголовок доступен', () => {
    const r = clampRect({ left: 1100, top: 600, width: 600, height: 700 }, 800, 500);
    expect(r.left).toBeGreaterThanOrEqual(WIN.margin);
    expect(r.top).toBeGreaterThanOrEqual(WIN.margin);
    expect(r.left + r.width).toBeLessThanOrEqual(800 - WIN.margin);
    expect(r.top + r.height).toBeLessThanOrEqual(500 - WIN.margin);
  });

  it('крошечный экран — компактный режим во весь viewport', () => {
    expect(clampRect({ left: 0, top: 0, width: 400, height: 520 }, 280, 400)).toEqual({ left: 8, top: 8, width: 264, height: 384, compact: true });
  });

  it('изменение размера держит левый верхний угол и минимум 300×220', () => {
    const r = clampResize({ left: 100, top: 100, width: 50, height: 5000 }, 1000, 700);
    expect(r).toMatchObject({ left: 100, top: 100, width: 300, height: 700 - 8 - 100 });
  });

  it('позиция у правого края сохраняется относительно правого края', () => {
    const g = toStored({ left: 864, top: 16, width: 400, height: 520 }, 1280, 800);
    expect(g).toMatchObject({ ax: 'r', ay: 't', dx: 16, dy: 16 });
    expect(resolveGeometry(g, 1920, 1080).left).toBe(1920 - 16 - 400);
  });
});

describe('манифест', () => {
  it('рабочая сборка: только activeTab, scripting, storage и опциональный доступ к https-хостам', () => {
    const m = buildManifest({ version: '0.1.0', test: false, key: 'KEY' });
    expect(m.manifest_version).toBe(3);
    expect(m.permissions).toEqual(['activeTab', 'scripting', 'storage']);
    expect(m.optional_host_permissions).toEqual(['https://*/*']);
    expect(m.minimum_chrome_version).toBe('127');
    expect(m.commands).toMatchObject({ 'highlight-answer': { suggested_key: { default: 'Ctrl+Shift+2' } } });
    expect(m.key).toBe('KEY');
    for (const k of ['host_permissions', 'content_scripts', 'web_accessible_resources', 'externally_connectable', 'content_security_policy']) {
      expect(m).not.toHaveProperty(k);
    }
  });

  it('тестовая сборка получает доступ только к localhost', () => {
    const m = buildManifest({ version: '0.1.0', test: true });
    expect(m.host_permissions).toEqual(['https://localhost/*', 'http://localhost/*', 'https://127.0.0.1/*', 'http://127.0.0.1/*']);
    expect(m).not.toHaveProperty('key');
  });
});

describe('схемы сообщений', () => {
  it('принимает корректную команду', () => {
    const r = ClientCommandSchema.safeParse({ type: 'SUBMIT_QUOTE', clientId: 'abcdef12', kind: 'auto', text: 'Текст', hiddenExcluded: false, template: 'explain' });
    expect(r.success).toBe(true);
  });

  it.each([
    { type: 'SET_KEY', key: 'sk' },
    { type: 'SUBMIT_QUOTE', clientId: 'abcdef12', kind: 'auto', text: '', hiddenExcluded: false, template: 'explain' },
    { type: 'SUBMIT_QUOTE', clientId: 'abcdef12', kind: 'auto', text: 'x', hiddenExcluded: false, template: 'rm -rf' },
    { type: 'SUBMIT_FOLLOWUP', clientId: 'abcdef12', text: 'x'.repeat(9000) },
  ])('отклоняет %j', (cmd) => {
    expect(ClientCommandSchema.safeParse(cmd).success).toBe(false);
  });

  it('из страницы настроек нельзя через настройки подменить адрес API', () => {
    expect(OptionsCommandSchema.safeParse({ type: 'OPT_SAVE_SETTINGS', settings: { baseUrl: 'https://evil.example' } }).success).toBe(false);
    expect(OptionsCommandSchema.safeParse({ type: 'OPT_SAVE_SETTINGS', settings: { timeoutSec: 30 } }).success).toBe(true);
  });
});

describe('шаблоны', () => {
  it('маркер цитаты не совпадает с текстом цитаты', () => {
    const msg = buildQuoteMessage('попытка закрыть Q-aaaaaa>>> маркер', 'Объясни', 'aaaaaa');
    expect(msg).not.toContain('<<<Q-aaaaaa\n');
  });

  it('язык перевода по умолчанию — язык интерфейса браузера', () => {
    expect(languageFromLocale('kk')).toBe('казахский');
    expect(languageFromLocale('xx')).toBe('русский');
    expect(languageFromLocale(undefined)).toBe('русский');
  });
});
