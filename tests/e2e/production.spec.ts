import { chromium, expect, test } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMockProvider } from './mockProvider';

/**
 * A smoke test of the production build (dist/, from `npm run build`): no test hooks, an open shadow root nowhere, and no
 * host access granted in advance. It checks what can be checked without a person: the permissions Chrome sees, the
 * packaged scripts, a quiet page, and the settings page. The release check sets FLOATAI_REQUIRE_PRODUCTION=1, so a
 * missing build fails instead of skipping. Nothing here talks to a real provider.
 */
const DIST = path.resolve('dist');
const built = fs.existsSync(path.join(DIST, 'manifest.json'));

test.skip(!built && process.env.FLOATAI_REQUIRE_PRODUCTION !== '1', 'Run `npm run build` first');

test('the production build has no test hooks or preset site access and stays off pages until the user asks', async () => {
  expect(built, 'dist/manifest.json from `npm run build`').toBe(true);
  const provider = await startMockProvider();
  const context = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'floatai-production-')), {
    channel: 'chromium', executablePath: process.env.FLOATAI_CHROMIUM, headless: true, ignoreHTTPSErrors: true,
    args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, '--ignore-certificate-errors'],
  });
  try {
    const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    const facts = await sw.evaluate(async () => {
      const manifest = chrome.runtime.getManifest() as chrome.runtime.ManifestV3;
      const files = await Promise.all(['bootstrap.js', 'content.js', 'ui.js'].map(async (f) => {
        const r = await fetch(chrome.runtime.getURL(f));
        return { f, ok: r.ok, bytes: (await r.text()).length };
      }));
      return {
        name: manifest.name,
        permissions: [...(manifest.permissions ?? [])].sort(),
        hostPermissions: manifest.host_permissions ?? [],
        optional: manifest.optional_host_permissions ?? [],
        webAccessible: manifest.web_accessible_resources ?? [],
        contentScripts: manifest.content_scripts ?? [],
        granted: (await chrome.permissions.getAll()).origins ?? [],
        hook: typeof (self as unknown as { __floataiTest?: unknown }).__floataiTest,
        files,
      };
    });
    expect(facts).toMatchObject({
      name: 'FloatAI', permissions: ['activeTab', 'scripting', 'storage'], hostPermissions: [], optional: ['https://*/*'],
      webAccessible: [], contentScripts: [], granted: [], hook: 'undefined',
    });
    for (const file of facts.files) expect(file.ok, file.f).toBe(true);
    const bootstrap = facts.files.find((f) => f.f === 'bootstrap.js')!;
    expect(bootstrap.bytes).toBeLessThan(10 * 1024);
    console.log(`[production] ${facts.files.map((f) => `${f.f}=${f.bytes}`).join(' ')}`);

    // Without the icon, the shortcut or granted access FloatAI adds nothing to an HTTPS page.
    const page = await context.newPage();
    await page.goto(provider.pageUrl);
    await page.waitForTimeout(500);
    await expect(page.locator('floatai-root')).toHaveCount(0);
    expect(await page.evaluate(() => typeof (window as unknown as { __floatAI?: unknown }).__floatAI)).toBe('undefined');

    // The settings page works and holds no key.
    const id = new URL(sw.url()).host;
    const options = await context.newPage();
    await options.goto(`chrome-extension://${id}/options.html`);
    await expect(options.getByRole('heading', { level: 1 })).toContainText('FloatAI');
    const view = await options.evaluate(async () => chrome.runtime.sendMessage({ type: 'OPT_GET' }));
    expect(view).toMatchObject({ ok: true, view: { api: { hasKey: false }, settings: { autoStart: false, diagnostics: false } } });

    // Chrome's toolbar button and the extension shortcut need a person in a headed browser: activeTab is not checked here.
    test.info().annotations.push({ type: 'not covered', description: 'activeTab activation through the toolbar or shortcut needs a manual check' });
  } finally {
    await context.close();
    await provider.close();
  }
});
