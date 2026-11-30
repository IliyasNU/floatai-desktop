import { chromium, expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromeProfile, closeAll, configure, launch, tempDir } from './fixtures';
import { captureBrowser, focusApp } from './moodleHarness';
import { MOCK_KEY, startMockProvider } from './mockProvider';

const url = process.env.FLOATAI_DESKTOP_MOODLE_URL ?? '';
test('Moodle text and image drop zones are filled through keyboard accessibility and saved', async () => {
  test.skip(!url, 'Set FLOATAI_DESKTOP_MOODLE_URL'); test.setTimeout(360000);
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(url)) throw new Error('Local only');
  const mock = await startMockProvider((body) => {
    let content = body?.messages?.at(-1)?.content;
    if (Array.isArray(content)) content = content.find((p: { type: string }) => p.type === 'text')?.text;
    try {
      const q = JSON.parse(String(content)).question as { heading: string; fields: Array<{ id: string; kind: string; options?: string[]; maxUses?: number }> };
      return JSON.stringify({ answers: q.fields.map((f, i) => ({ field: f.id, value: f.kind === 'order' ? f.options!.map((_x, j) => j + 1).reverse() : f.kind === 'marker' ? f.maxUses === 2 ? [{ x: .25, y: .55 }, { x: .75, y: .55 }] : [{ x: i === 0 ? .25 : .75, y: .55 }] : String(Math.min(i + 1, f.options!.length)) })), reason: 'Drop fixture' });
    } catch { return undefined; }
  });
  const browser = await chromium.launchPersistentContext(chromeProfile('drop-chrome'), { channel: 'chrome', headless: false, viewport: null });
  try {
    const page = browser.pages()[0]!;
    const stand = JSON.parse(readFileSync(join(__dirname, '../../../tests/moodle-stand/stand.json'), 'utf8'));
    await page.goto(`${url}/login/index.php`); await page.waitForLoadState('networkidle');
    await page.locator('#username').fill(stand.student); await page.locator('#password').fill(stand.password);
    await Promise.all([page.waitForURL((u) => !u.pathname.startsWith('/login/')), page.locator('#loginbtn').click()]);
    await page.goto(`${url}/mod/quiz/view.php?id=1`); await page.getByRole('button', { name: /Attempt quiz|Continue your attempt|Re-attempt quiz/ }).first().click();
    if (await page.locator('#id_submitbutton').isVisible().catch(() => false)) await page.locator('#id_submitbutton').click();
    await page.waitForURL(/attempt\.php/); const attempt = new URL(page.url());
    const { app, win } = await launch(tempDir('drops')); await configure(win, mock.url, MOCK_KEY); await win.getByTestId('back').click();
    await captureBrowser(app, page); await win.getByTestId('moodle-panel').locator('summary').click();
    for (const number of [0, 1, 9, 10, 11, 12, 13, 14]) {
      const current = new URL(attempt); current.searchParams.set('page', String(number)); await page.goto(current.toString()); await page.waitForLoadState('networkidle');
      await focusApp(app); await win.getByTestId('moodle-read').click(); await expect(win.getByTestId('moodle-read')).toBeEnabled({ timeout: 35000 });
      expect(await win.getByTestId('moodle-question').isVisible(), `Page ${number}: ${await win.getByTestId('moodle-status').textContent() ?? ''}`).toBe(true);
      if (number === 1) { await expect(win.getByTestId('moodle-solve')).toBeDisabled(); continue; }
      if (number >= 11) { await win.getByTestId('moodle-prepare').click(); await expect(win.getByTestId('moodle-prepare')).toBeEnabled({ timeout: 60000 }); }
      expect(await win.getByTestId('moodle-solve').isEnabled(), `Page ${number}: ${await win.getByTestId('moodle-status').textContent() ?? ''}`).toBe(true);
      await win.getByTestId('moodle-solve').click(); await expect(win.getByTestId('moodle-answer')).toBeVisible();
      await focusApp(app); await win.getByTestId('moodle-apply').click(); await expect(win.getByTestId('moodle-read')).toBeEnabled({ timeout: 60000 });
      expect(await win.getByTestId('moodle-status').textContent(), `Page ${number}`).toContain('Готово:');
      const values = () => page.locator('.que input[type=hidden][name*="_p"], .que input[type=hidden][name*="_response"], .que input[type=hidden].choices').evaluateAll((els) => els.map((el) => ({ name: (el as HTMLInputElement).name, value: (el as HTMLInputElement).value })));
      const expected = await values(); expect(expected.length).toBeGreaterThan(0); expect(expected.every((v) => v.value !== '0' && v.value !== '')).toBe(true);
      await page.locator('input[name=next]').click(); await page.waitForURL((u) => u.searchParams.get('page') === String(number + 1)); await page.goto(current.toString());
      expect(await values()).toEqual(expected);
    }
  } finally { await closeAll(); await browser.close(); await mock.close(); }
});
