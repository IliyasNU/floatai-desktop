import { chromium, expect, test, type BrowserContext } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMockProvider } from './mockProvider';

test('automatic click mode works in new tabs and after a browser restart without the shortcut', async () => {
  const provider = await startMockProvider();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'floatai-autostart-'));
  const dist = path.resolve('dist-test');
  const launch = () => chromium.launchPersistentContext(profile, {
    channel: 'chromium', executablePath: process.env.FLOATAI_CHROMIUM,
    headless: true, ignoreHTTPSErrors: true,
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`, '--ignore-certificate-errors'],
  });
  let browser: BrowserContext | undefined;
  try {
    browser = await launch();
    let worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent('serviceworker');
    const id = new URL(worker.url()).host;
    const options = await browser.newPage();
    await options.goto(`chrome-extension://${id}/options.html`);
    // Declining Chrome's prompt must not silently enable the setting.
    await options.evaluate(() => { chrome.permissions.request = async () => false; });
    await options.getByRole('button', { name: 'Включить автозапуск и режим «По клику»', exact: true }).click();
    await expect(options.getByRole('alert')).toContainText('Автозапуск не включён');
    const declined = await options.evaluate(async () => chrome.runtime.sendMessage({ type: 'OPT_GET' }));
    expect(declined.view.settings.autoStart).toBe(false);
    await options.reload();
    // Test builds grant localhost access. Production asks Chrome for access in the enable button.
    await worker.evaluate(async ({ endpoint }) => {
      const u = new URL(endpoint);
      await chrome.storage.local.set({ api: {
        baseUrl: endpoint.replace(/\/chat\/completions$/, ''), origin: u.origin, host: u.host,
        endpoint, permissionPattern: 'https://localhost/*', model: 'mock-model', apiKey: 'test-autostart-key', verified: null,
      } });
    }, { endpoint: provider.endpoint });
    const page = await browser.newPage();
    await page.goto(`${provider.origin}/quiz/page-1.html`);
    await expect(page.locator('floatai-root')).toHaveCount(0);
    const configured = await options.evaluate(async () => chrome.runtime.sendMessage({ type: 'OPT_SAVE_SETTINGS', settings: { autoStart: true, answerTrigger: 'click' } }));
    expect(configured.ok).toBe(true);
    await expect(page.locator('floatai-root')).toHaveCount(1); // Already open tab, no refresh needed.
    await expect(page.locator('.fa-window')).toBeHidden();
    expect(provider.requests.filter(r => r.path.endsWith('/chat/completions'))).toHaveLength(0);
    provider.answer = 'Paris';
    await page.bringToFront();
    await page.locator('#question-1 .qtext p').click();
    await expect(page.locator('#q1-answer')).toHaveValue('Paris');
    await page.locator('#next-page').click();
    await expect(page.locator('floatai-root')).toHaveCount(1);
    provider.answer = '5';
    await page.locator('#question-2 .qtext p').click();
    await expect(page.locator('#q2-answer')).toHaveValue('5');
    await expect(page.locator('.fa-window')).toBeHidden();
    await browser.close();

    browser = await launch();
    worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent('serviceworker');
    const restarted = await browser.newPage();
    await restarted.goto(`${provider.origin}/quiz/page-2.html`);
    await expect(restarted.locator('floatai-root')).toHaveCount(1);
    await restarted.bringToFront();
    await restarted.locator('#question-2 .qtext p').click();
    await expect(restarted.locator('#q2-answer')).toHaveValue('5');
    const settings = await browser.newPage();
    await settings.goto(`chrome-extension://${id}/options.html`);
    await settings.evaluate(async () => chrome.runtime.sendMessage({ type: 'OPT_SAVE_SETTINGS', settings: { exclusions: ['localhost'] } }));
    const excluded = await browser.newPage();
    await excluded.goto(`${provider.origin}/quiz/page-1.html`);
    await excluded.waitForTimeout(700);
    await expect(excluded.locator('floatai-root')).toHaveCount(0);
    await settings.evaluate(async () => chrome.runtime.sendMessage({ type: 'OPT_SAVE_SETTINGS', settings: { exclusions: [], autoStart: false } }));
    await excluded.reload();
    await excluded.waitForTimeout(700);
    await expect(excluded.locator('floatai-root')).toHaveCount(0);
  } finally {
    await browser?.close();
    await provider.close();
  }
});
