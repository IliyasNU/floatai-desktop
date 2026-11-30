/** Opt-in test against an isolated local Moodle. Only the assertions and Moodle's own Next button use the DOM.
 * Reads, model requests and answer writes go through the actual desktop panel and Windows UI Automation.
 * FLOATAI_DESKTOP_MOODLE_URL=http://localhost:8767 npx playwright test moodle-stand.spec.ts
 */
import { chromium, expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromeProfile, closeAll, configure, launch, tempDir } from './fixtures';
import { captureBrowser, focusApp } from './moodleHarness';
import { MOCK_KEY, startMockProvider } from './mockProvider';

const url = process.env.FLOATAI_DESKTOP_MOODLE_URL ?? '';
test('real Moodle saves desktop choices, text, units, matching, gaps and Cloze answers', async () => {
  test.skip(!url, 'Set FLOATAI_DESKTOP_MOODLE_URL to an isolated local stand');
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(url)) throw new Error('Local test stand only');
  test.setTimeout(360000);
  const stand = JSON.parse(readFileSync(join(__dirname, '../../../tests/moodle-stand/stand.json'), 'utf8')) as { student: string; password: string };
  const answers: Record<string, string | number[]> = { 'Question 3': '1', 'Question 4': [1, 3], 'Question 5': 'Paris' };
  const mock = await startMockProvider((body) => {
    const raw = body?.messages?.at(-1)?.content;
    if (typeof raw !== 'string') return undefined;
    try {
      const q = JSON.parse(raw).question as { heading: string; fields: Array<{ id: string; kind: string }> };
      const values = q.fields.map((f, i) => ({ field: f.id, value: answers[q.heading] ?? (f.kind === 'text' ? i === 0 && q.heading === 'Question 31' ? 'Paris' : '2' : f.kind === 'many' ? [1, 3] : '1') }));
      return JSON.stringify({ answers: values, reason: 'Local stand oracle (tests application, not model accuracy)' });
    } catch { return undefined; }
  });
  const browser = await chromium.launchPersistentContext(chromeProfile('desktop-real-moodle'), { channel: 'chrome', headless: false, viewport: null });
  try {
    const page = browser.pages()[0]!;
    await page.goto(`${url}/login/index.php`);
    await page.waitForLoadState('networkidle');
    await page.locator('#username').fill(stand.student);
    await page.locator('#password').fill(stand.password);
    await Promise.all([page.waitForURL((u) => !u.pathname.startsWith('/login/'), { timeout: 15000 }), page.locator('#loginbtn').click()]);
    await page.goto(`${url}/mod/quiz/view.php?id=1`);
    await page.getByRole('button', { name: /Attempt quiz|Continue your attempt|Re-attempt quiz/ }).first().click();
    if (await page.locator('#id_submitbutton').isVisible().catch(() => false)) await page.locator('#id_submitbutton').click();
    await page.waitForURL(/attempt\.php/);
    const attemptUrl = new URL(page.url()); attemptUrl.searchParams.set('page', '2');
    await page.goto(attemptUrl.toString());
    await expect(page.locator('.que')).toHaveCount(3);
    const { app, win } = await launch(tempDir('desktop-moodle-stand'));
    await configure(win, mock.url, MOCK_KEY);
    await win.getByTestId('back').click();
    await captureBrowser(app, page);
    await win.getByTestId('moodle-panel').locator('summary').click();
    for (let i = 1; i <= 3; i++) {
      await focusApp(app);
      await win.getByTestId('moodle-read').click();
      await expect(win.getByTestId('moodle-read')).toBeEnabled({ timeout: 35000 });
      expect(await win.getByTestId('moodle-question').isVisible(), await win.getByTestId('moodle-status').textContent() ?? '').toBe(true);
      await win.getByTestId('moodle-question').selectOption(`Q${i}`);
      await expect(win.getByTestId('moodle-solve')).toBeEnabled();
      await win.getByTestId('moodle-solve').click();
      await expect(win.getByTestId('moodle-answer')).toBeVisible();
      await focusApp(app);
      await win.getByTestId('moodle-apply').click();
      await expect(win.getByTestId('moodle-read')).toBeEnabled({ timeout: 45000 });
      expect(await win.getByTestId('moodle-status').textContent()).toContain('Готово:');
    }
    const qs = page.locator('.que');
    await expect(qs.nth(0).locator('input[type=radio]').first()).toBeChecked();
    await expect(qs.nth(1).locator('input[type=checkbox]').nth(0)).toBeChecked();
    await expect(qs.nth(1).locator('input[type=checkbox]').nth(1)).not.toBeChecked();
    await expect(qs.nth(1).locator('input[type=checkbox]').nth(2)).toBeChecked();
    await expect(qs.nth(2).locator('input[type=text]')).toHaveValue('Paris');
    // Save with Moodle itself, then load a fresh server response. The desktop app never presses Next.
    await page.locator('input[name=next]').click();
    await page.waitForURL((u) => u.searchParams.get('page') === '3');
    await page.goto(attemptUrl.toString());
    await expect(page.locator('.que').nth(0).locator('input[type=radio]').first()).toBeChecked();
    await expect(page.locator('.que').nth(1).locator('input[type=checkbox]').nth(0)).toBeChecked();
    await expect(page.locator('.que').nth(1).locator('input[type=checkbox]').nth(2)).toBeChecked();
    await expect(page.locator('.que').nth(2).locator('input[type=text]')).toHaveValue('Paris');
    expect(mock.requests.filter((r) => r.path.includes('completions'))).toHaveLength(3);

    // Exercise the same production path on the other real Moodle renderers, then compare a fresh server response.
    for (const c of [{ page: 3, questions: ['Q1', 'Q3'] }, { page: 4, questions: ['Q5', 'Q8'] }, { page: 8, questions: ['Q1'] }]) {
      const currentUrl = new URL(attemptUrl); currentUrl.searchParams.set('page', String(c.page));
      await page.goto(currentUrl.toString());
      for (const qid of c.questions) {
        await focusApp(app);
        await win.getByTestId('moodle-read').click();
        await expect(win.getByTestId('moodle-read')).toBeEnabled({ timeout: 35000 });
        expect(await win.getByTestId('moodle-question').isVisible(), await win.getByTestId('moodle-status').textContent() ?? '').toBe(true);
        await win.getByTestId('moodle-question').selectOption(qid);
        await expect(win.getByTestId('moodle-solve')).toBeEnabled();
        await win.getByTestId('moodle-solve').click();
        await expect(win.getByTestId('moodle-answer')).toBeVisible();
        await focusApp(app);
        await win.getByTestId('moodle-apply').click();
        await expect(win.getByTestId('moodle-read')).toBeEnabled({ timeout: 45000 });
        expect(await win.getByTestId('moodle-status').textContent()).toContain('Готово:');
      }
      const values = () => page.locator('#responseform').evaluate((form) => Array.from(form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input[type=radio],input[type=checkbox],input[type=text],select,textarea')).map((el) => ({ id: el.id, value: el.value, checked: el instanceof HTMLInputElement && (el.type === 'radio' || el.type === 'checkbox') ? el.checked : null })));
      const expected = await values();
      await page.locator('input[name=next]').click();
      await page.waitForURL((u) => u.searchParams.get('page') === String(c.page + 1));
      await page.goto(currentUrl.toString());
      expect(await values()).toEqual(expected);
    }
    expect(mock.requests.filter((r) => r.path.includes('completions'))).toHaveLength(8);
  } finally { await closeAll(); await browser.close(); await mock.close(); }
});
