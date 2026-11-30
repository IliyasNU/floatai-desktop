import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

export default tseslint.config(
  { ignores: ['dist/**', 'dist-test/**', 'node_modules/**', 'coverage/**', '.playwright/**', 'test-results/**', 'playwright-report/**', 'desktop/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser, chrome: 'readonly', __FLOATAI_TEST__: 'readonly' } },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'no-console': 'error',
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'no-restricted-properties': [
        'error',
        { property: 'innerHTML', message: 'Используйте textContent или React-разметку.' },
        { property: 'outerHTML', message: 'Сырой HTML запрещён.' },
        { property: 'insertAdjacentHTML', message: 'Сырой HTML запрещён.' },
      ],
      'no-restricted-syntax': [
        'error',
        { selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']", message: 'Сырой HTML запрещён.' },
      ],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  { files: ['src/background/diag.ts'], rules: { 'no-console': 'off' } },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/background/adapter.ts'],
    rules: {
      'no-restricted-globals': ['error', { name: 'fetch', message: 'Сетевые запросы — только через src/background/adapter.ts' }],
    },
  },
  {
    files: ['tests/**/*.{ts,tsx,mjs}', 'build/**/*.ts', 'scripts/**/*.mjs', '*.config.{ts,js}', 'vite.*.ts'],
    languageOptions: { globals: { ...globals.node } },
  },
);
