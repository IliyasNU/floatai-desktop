import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

export default tseslint.config(
  { ignores: ['out/**', 'release/**', 'node_modules/**', 'test-results/**', 'playwright-report/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'no-restricted-properties': [
        'error',
        { property: 'innerHTML', message: 'Use textContent or React markup.' },
        { property: 'outerHTML', message: 'Raw HTML is not allowed.' },
        { property: 'insertAdjacentHTML', message: 'Raw HTML is not allowed.' },
      ],
      'no-restricted-syntax': [
        'error',
        { selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']", message: 'Raw HTML is not allowed.' },
      ],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  { files: ['src/renderer/**/*.{ts,tsx}'], languageOptions: { globals: { ...globals.browser } } },
  {
    files: ['src/renderer/**/*.{ts,tsx}', 'src/preload/**/*.ts'],
    rules: {
      'no-restricted-globals': ['error', { name: 'fetch', message: 'Network requests run in the main process only.' }],
      'no-restricted-imports': ['error', { patterns: ['node:*', '../main/*', '../platform/*'] }],
    },
  },
  { files: ['src/main/**/*.ts', 'src/platform/**/*.ts', 'src/core/**/*.ts'], languageOptions: { globals: { ...globals.node } } },
  { files: ['tests/**/*.{ts,tsx}', 'scripts/**/*.mjs', '*.config.{ts,js}'], languageOptions: { globals: { ...globals.node } } },
  // research scripts run in Node and pass callbacks into the browser page
  { files: ['research/**/*.mjs'], languageOptions: { globals: { ...globals.node, ...globals.browser } } },
);
