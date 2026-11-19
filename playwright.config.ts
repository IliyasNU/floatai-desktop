import { defineConfig } from '@playwright/test';

// Браузерные проверки настоящего расширения (сборка dist-test) в Chromium из Playwright.
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  workers: 1,
  reporter: 'list',
  use: { trace: 'retain-on-failure' },
});
