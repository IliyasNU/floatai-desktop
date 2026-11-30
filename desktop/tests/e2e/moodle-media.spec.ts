import { chromium, expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromeProfile, closeAll, configure, launch, tempDir } from './fixtures';
import { captureBrowser, focusApp } from './moodleHarness';
import { MOCK_KEY, startMockProvider } from './mockProvider';
import { walk, type UiaNode } from '../../src/core/moodle';

const url = process.env.FLOATAI_DESKTOP_MOODLE_URL ?? '';
const mediaId = process.env.FLOATAI_MEDIA_CMID ?? '';
const essay = 'Clear explanations make difficult ideas easier.\nExamples help readers understand.';
async function attempt(page: Page, id: string): Promise<void> {
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(url)) throw new Error('Local stand only');
  const stand = JSON.parse(readFileSync(join(__dirname, '../../../tests/moodle-stand/stand.json'), 'utf8')) as { student: string; password: string };
  await page.goto(`${url}/login/index.php`); await page.waitForLoadState('networkidle');
  await page.locator('#username').fill(stand.student); await page.locator('#password').fill(stand.password);
  await Promise.all([page.waitForURL((u) => !u.pathname.startsWith('/login/'), { timeout: 15000 }), page.locator('#loginbtn').click()]);
  await page.goto(`${url}/mod/quiz/view.php?id=${id}`);
  await page.getByRole('button', { name: /Attempt quiz|Continue your attempt|Re-attempt quiz/ }).first().click();
  if (await page.locator('#id_submitbutton').isVisible().catch(() => false)) await page.locator('#id_submitbutton').click();
  await page.waitForURL(/attempt\.php/);
}
test.afterEach(closeAll);
test('TinyMCE receives paragraphs through plain-text paste and saves them on Moodle', async () => {
  test.skip(!url, 'Set FLOATAI_DESKTOP_MOODLE_URL'); test.setTimeout(150000);
  const mock = await startMockProvider(() => JSON.stringify({ answers: [{ field: 'F1', value: essay }], reason: 'Essay fixture' }));
  const browser = await chromium.launchPersistentContext(chromeProfile('tiny-chrome'), { channel: 'chrome', headless: false, viewport: null });
  try {
    const page = browser.pages()[0]!; await attempt(page, '1');
    const target = new URL(page.url()); target.searchParams.set('page', '17'); await page.goto(target.toString());
    const { app, win } = await launch(tempDir('tiny'));
    await configure(win, mock.url, MOCK_KEY); await win.getByTestId('back').click(); await captureBrowser(app, page);
    await win.getByTestId('moodle-panel').locator('summary').click(); await focusApp(app);
    await win.getByTestId('moodle-read').click(); await expect(win.getByTestId('moodle-read')).toBeEnabled({ timeout: 35000 });
    expect(await win.getByTestId('moodle-solve').isEnabled(), await win.getByTestId('moodle-status').textContent() ?? '').toBe(true);
    await win.getByTestId('moodle-solve').click(); await expect(win.getByTestId('moodle-answer')).toBeVisible();
    await focusApp(app); await win.getByTestId('moodle-apply').click(); await expect(win.getByTestId('moodle-read')).toBeEnabled({ timeout: 45000 });
    expect(await win.getByTestId('moodle-status').textContent()).toContain('Готово:');
    const body = page.frameLocator('iframe.tox-edit-area__iframe').locator('body');
    await expect(body).toContainText('Clear explanations'); await expect(body).toContainText('Examples help');
    await page.locator('input[name=next]').click(); await page.waitForURL((u) => u.searchParams.get('page') === '18'); await page.goto(target.toString());
    await expect(page.frameLocator('iframe.tox-edit-area__iframe').locator('body')).toContainText('Examples help');
    await focusApp(app); await win.getByTestId('moodle-read').click(); await expect(win.getByTestId('moodle-read')).toBeEnabled({ timeout: 35000 });
    await expect(win.getByTestId('moodle-solve')).toBeDisabled();
    expect(mock.requests.filter((r) => r.path.includes('completions'))).toHaveLength(1);
  } finally { await closeAll(); await browser.close(); await mock.close(); }
});

test('question pictures are previewed, labeled for the provider and checked again before writes', async () => {
  test.skip(!url || !mediaId, 'Set the local stand and FLOATAI_MEDIA_CMID after moodle-media.php'); test.setTimeout(240000);
  const mock = await startMockProvider((body) => {
    const parts = body?.messages?.at(-1)?.content;
    const text = Array.isArray(parts) ? JSON.stringify(parts.filter((p: { type: string }) => p.type === 'text')) : String(parts);
    return JSON.stringify({ answers: [{ field: 'F1', value: text.includes('Question 2') ? '4' : '1' }], reason: 'Media fixture' });
  });
  const browser = await chromium.launchPersistentContext(chromeProfile('media-chrome'), { channel: 'chrome', headless: false, viewport: null });
  try {
    const page = browser.pages()[0]!; await attempt(page, mediaId);
    await expect(page.locator('.que .answer img, .que .qtext img')).toHaveCount(2);
    const { app, win } = await launch(tempDir('media'));
    await configure(win, mock.url, MOCK_KEY); await win.getByTestId('back').click(); await captureBrowser(app, page);
    await win.getByTestId('moodle-panel').locator('summary').click();
    for (let question = 1; question <= 2; question++) {
      await focusApp(app); await win.getByTestId('moodle-read').click(); await expect(win.getByTestId('moodle-read')).toBeEnabled({ timeout: 35000 });
      await expect(win.getByTestId('moodle-solve')).toBeDisabled();
      if (question === 1) {
        const tree = await app.evaluate(async () => {
          const h = (globalThis as unknown as { __floatai: { getTarget(): { snapshot: { window: { hwnd: string } } }; helper: { request<T>(cmd: string, args: object): Promise<T> } } }).__floatai;
          return h.helper.request<{ tree: UiaNode }>('dumpTree', { hwnd: h.getTarget().snapshot.window.hwnd, maxDepth: 35, maxNodes: 3000 });
        });
        const rect = [...walk(tree.tree)].find((n) => n.type === 'Image' && n.name === 'Option picture')!.rect!;
        await app.evaluate(({ BrowserWindow, screen }, r) => {
          const dip = screen.screenToDipRect(null, { x: Math.round(r.x + r.width - 18), y: Math.round(r.y + 2), width: 14, height: 14 });
          const overlay = new BrowserWindow({ ...dip, frame: false, show: false, focusable: false, alwaysOnTop: true, skipTaskbar: true, backgroundColor: '#ff0000' });
          (globalThis as unknown as { testCover: Electron.BrowserWindow }).testCover = overlay;
          overlay.showInactive();
        }, rect);
        try {
          await focusApp(app); await win.getByTestId('moodle-prepare').click(); await expect(win.getByTestId('moodle-prepare')).toBeEnabled({ timeout: 60000 });
          await expect(win.getByTestId('moodle-status')).toContainText('image_occluded'); expect(mock.requests).toHaveLength(0);
        } finally { await app.evaluate(() => (globalThis as unknown as { testCover: Electron.BrowserWindow }).testCover.destroy()); }
      }
      await win.getByTestId('moodle-prepare').click(); await expect(win.getByTestId('moodle-prepare')).toBeEnabled({ timeout: 60000 });
      expect(await win.getByTestId('moodle-image').count(), await win.getByTestId('moodle-status').textContent() ?? '').toBe(question === 1 ? 2 : 1);
      await win.getByTestId('moodle-solve').click(); await expect(win.getByTestId('moodle-answer')).toBeVisible();
      if (question === 2) {
        await page.locator('.que .answer img, .que .qtext img').evaluate((im) => { (im as HTMLElement).style.filter = 'invert(1)'; });
        await focusApp(app); await win.getByTestId('moodle-apply').click(); await expect(win.getByTestId('moodle-read')).toBeEnabled({ timeout: 60000 });
        await expect(win.getByTestId('moodle-status')).toContainText('изменилось');
        await expect(page.locator('.que input[type=text]')).toHaveValue('');
        break;
      }
      await focusApp(app); await win.getByTestId('moodle-apply').click(); await expect(win.getByTestId('moodle-read')).toBeEnabled({ timeout: 60000 });
      expect(await win.getByTestId('moodle-status').textContent()).toContain('Готово:');
      await expect(page.locator('.que input[type=radio]').first()).toBeChecked();
      await page.locator('input[name=next]').click(); await page.waitForURL((u) => u.searchParams.get('page') === '1');
    }
    const requests = mock.requests.filter((r) => r.path.includes('completions'));
    expect(requests).toHaveLength(2);
    const parts = requests[0]!.body!.messages!.at(-1)!.content as Array<{ type: string; text?: string }>;
    expect(parts.filter((p) => p.type === 'image_url')).toHaveLength(2);
    expect(JSON.stringify(parts.filter((p) => p.type === 'text'))).toContain('F1, option 1');
  } finally { await closeAll(); await browser.close(); await mock.close(); }
});
