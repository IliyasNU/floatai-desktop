import { chromium, expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromeProfile, closeAll, configure, launch, tempDir } from './fixtures';
import { MOCK_KEY, startMockProvider } from './mockProvider';
import { captureBrowser, focusApp } from './moodleHarness';

const fixture = `<!doctype html><title>Moodle adapter fixture</title><form id="responseform" aria-label="Quiz responses" onsubmit="event.preventDefault();window.submitted=true">
<h3 class="no">Question 1</h3><p>Which planet is red?</p>
<label><input type="radio" id="q1:1_answer0" name="q1:1_answer">Mars</label><label><input type="radio" id="q1:1_answer1" name="q1:1_answer">Venus</label>
<h3 class="no">Question 2</h3><p>Select prime numbers.</p>
<label><input type="checkbox" id="q1:2_choice0">2</label><label><input type="checkbox" id="q1:2_choice1">4</label><label><input type="checkbox" id="q1:2_choice2">5</label>
<h3 class="no">Question 3</h3><p>Capital of France?</p><label>Answer<input id="q1:3_answer"></label>
<h3 class="no">Question 4</h3><p>Convert 2 metres to centimetres.</p><label>Number<input id="q1:4_answer"></label><label><input type="radio" id="q1:4_unit_1" name="q1:4_unit">m</label><label><input type="radio" id="q1:4_unit_2" name="q1:4_unit">cm</label>
<h3 class="no">Question 5</h3><p>Match Earth and Mars with their descriptions.</p><label>Earth<select id="menuq1:5_sub0"><option value="">Choose...</option><option value="0">Blue planet</option><option>Red planet</option></select></label><label>Mars<select id="menuq1:5_sub1"><option value="">Choose...</option><option>Blue planet</option><option>Red planet</option></select></label>
<h3 class="no">Question 6</h3><p>Embedded answers: France, two plus two, a planet, and primes.</p><label>France<input id="q1:6_sub1_answer"></label><label>2+2<input id="q1:6_sub2_answer"></label><label>Planet<select id="q1:6_sub3_answer"><option> </option><option value="0">Mars</option><option>Venus</option></select></label><label><input type="checkbox" id="q1:6_sub4_choice0">2</label><label><input type="checkbox" id="q1:6_sub4_choice1">4</label><label><input type="checkbox" id="q1:6_sub4_choice2">5</label>
<button name="next">Next page</button></form><script>window.events=[];for(const t of ['input','change','click'])document.addEventListener(t,e=>window.events.push(t+':'+e.target.id));</script>`;

const answers: Record<string, Array<string | number[]>> = {
  'Question 1': ['1'], 'Question 2': [[1, 3]], 'Question 3': ['Paris'], 'Question 4': ['200', '2'], 'Question 5': ['1', '2'], 'Question 6': ['Paris', '4', '1', [1, 3]],
};

test.describe('desktop Moodle through Chrome UI Automation', () => {
  test.afterEach(closeAll);
  test('reads, requests, previews and applies supported fields without DOM access in the app', async () => {
    test.setTimeout(240000);
    const server = createServer((_req, res) => { res.setHeader('content-type', 'text/html'); res.end(fixture); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const mock = await startMockProvider((body) => {
      const last = body?.messages?.at(-1)?.content;
      if (typeof last !== 'string') return undefined;
      try {
        const q = JSON.parse(last).question as { heading: string };
        return JSON.stringify({ answers: answers[q.heading]!.map((value, i) => ({ field: `F${i + 1}`, value })), reason: 'Fixture answer' });
      } catch { return undefined; }
    });
    const context = await chromium.launchPersistentContext(chromeProfile('moodle-chrome'), { channel: 'chrome', headless: false, viewport: null });
    try {
      const page = context.pages()[0]!;
      await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
      const { app, win } = await launch(tempDir('moodle'));
      await configure(win, mock.url, MOCK_KEY);
      await win.getByTestId('back').click();
      await captureBrowser(app, page);
      await win.getByTestId('moodle-panel').locator('summary').click();
      for (let i = 1; i <= 6; i++) {
        await focusApp(app);
        await win.getByTestId('moodle-read').click();
        await expect(win.getByTestId('moodle-read')).toBeEnabled({ timeout: 35000 });
        expect(await win.getByTestId('moodle-question').isVisible(), await win.getByTestId('moodle-status').textContent() ?? '').toBe(true);
        await win.getByTestId('moodle-question').selectOption(`Q${i}`);
        await expect(win.getByTestId('moodle-solve')).toBeEnabled();
        await win.getByTestId('moodle-solve').click();
        await expect(win.getByTestId('moodle-answer')).toBeVisible();
        if (i === 6) await win.screenshot({ path: 'test-results/moodle-panel.png' });
        await focusApp(app);
        await win.getByTestId('moodle-apply').click();
        await expect(win.getByTestId('moodle-status')).toContainText(/Готово:|остановлено|недоступна|ошибка/i, { timeout: 45000 });
        expect(await win.getByTestId('moodle-status').textContent()).toContain('Готово:');
      }
      await expect(page.locator('[id="q1:1_answer0"]')).toBeChecked();
      await expect(page.locator('[id="q1:1_answer1"]')).not.toBeChecked();
      await expect(page.locator('[id="q1:2_choice0"]')).toBeChecked();
      await expect(page.locator('[id="q1:2_choice1"]')).not.toBeChecked();
      await expect(page.locator('[id="q1:2_choice2"]')).toBeChecked();
      await expect(page.locator('[id="q1:3_answer"]')).toHaveValue('Paris');
      await expect(page.locator('[id="q1:4_answer"]')).toHaveValue('200');
      await expect(page.locator('[id="q1:4_unit_2"]')).toBeChecked();
      await expect(page.locator('[id="menuq1:5_sub0"]')).toHaveValue('0');
      await expect(page.locator('[id="menuq1:5_sub1"]')).toHaveValue('Red planet');
      await expect(page.locator('[id="q1:6_sub1_answer"]')).toHaveValue('Paris');
      await expect(page.locator('[id="q1:6_sub2_answer"]')).toHaveValue('4');
      await expect(page.locator('[id="q1:6_sub3_answer"]')).toHaveValue('0');
      await expect(page.locator('[id="q1:6_sub4_choice2"]')).toBeChecked();
      expect(await page.evaluate(() => (window as unknown as { submitted?: boolean }).submitted)).toBeUndefined();
      expect(mock.requests.filter((r) => r.path.includes('completions'))).toHaveLength(6);

      // A filled answer is protected; no extra API call.
      await focusApp(app);
      await win.getByTestId('moodle-read').click();
      await expect(win.getByTestId('moodle-question')).toBeVisible({ timeout: 35000 });
      await expect(win.getByTestId('moodle-solve')).toBeDisabled();
      expect(mock.requests.filter((r) => r.path.includes('completions'))).toHaveLength(6);

      // Editing another field after the response invalidates the whole page snapshot, without writes.
      await page.reload();
      await captureBrowser(app, page);
      await focusApp(app);
      await win.getByTestId('moodle-read').click();
      await expect(win.getByTestId('moodle-question')).toBeVisible({ timeout: 35000 });
      await win.getByTestId('moodle-question').selectOption('Q1');
      await win.getByTestId('moodle-solve').click();
      await expect(win.getByTestId('moodle-answer')).toBeVisible();
      await page.locator('[id="q1:3_answer"]').fill('manual draft');
      await focusApp(app);
      await win.getByTestId('moodle-apply').click();
      await expect(win.getByTestId('moodle-status')).toContainText('changed', { timeout: 45000 });
      await expect(page.locator('[id="q1:1_answer0"]')).not.toBeChecked();
      await expect(page.locator('[id="q1:3_answer"]')).toHaveValue('manual draft');

      // Navigation never applies a pending response to another page, even in the same window.
      await page.reload();
      await captureBrowser(app, page);
      await focusApp(app);
      await win.getByTestId('moodle-read').click();
      await expect(win.getByTestId('moodle-question')).toBeVisible({ timeout: 35000 });
      await win.getByTestId('moodle-question').selectOption('Q1');
      await win.getByTestId('moodle-solve').click();
      await expect(win.getByTestId('moodle-answer')).toBeVisible();
      await page.goto('about:blank');
      await focusApp(app);
      await win.getByTestId('moodle-apply').click();
      await expect(win.getByTestId('moodle-status')).toContainText('not_moodle', { timeout: 45000 });
      expect(page.url()).toBe('about:blank');

    } finally {
      await closeAll(); await context.close(); await mock.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
