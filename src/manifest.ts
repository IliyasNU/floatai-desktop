import { CHOICE_HINT_COMMAND, DEFAULT_CHOICE_HINT_SHORTCUT } from './shared/constants';

export interface ManifestOptions {
  version: string;
  /** Тестовая сборка: заранее выданный доступ к localhost для e2e и без фиксированного ключа. */
  test: boolean;
  key?: string;
}

export const ICONS = {
  '16': 'icons/icon-16.png',
  '32': 'icons/icon-32.png',
  '48': 'icons/icon-48.png',
  '128': 'icons/icon-128.png',
} as const;

export function buildManifest({ version, test, key }: ManifestOptions): Record<string, unknown> {
  const manifest: Record<string, unknown> = {
    manifest_version: 3,
    name: test ? 'FloatAI (test build)' : 'FloatAI',
    version,
    description: 'Объяснение выделенного текста поверх страницы через вашу модель и ваш ключ.',
    minimum_chrome_version: '127',
    icons: ICONS,
    action: { default_title: 'FloatAI', default_icon: ICONS },
    commands: {
      [CHOICE_HINT_COMMAND]: {
        suggested_key: { default: DEFAULT_CHOICE_HINT_SHORTCUT },
        description: 'Отметить вариант по выделенному тексту',
      },
    },
    background: { service_worker: 'background.js', type: 'module' },
    options_ui: { page: 'options.html', open_in_tab: true },
    permissions: ['activeTab', 'scripting', 'storage'],
    optional_host_permissions: ['https://*/*'],
    incognito: 'not_allowed',
  };
  if (key) manifest.key = key;
  if (test) {
    manifest.host_permissions = ['https://localhost/*', 'http://localhost/*', 'https://127.0.0.1/*', 'http://127.0.0.1/*'];
  }
  return manifest;
}
