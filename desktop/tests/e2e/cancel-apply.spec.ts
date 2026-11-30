import { chromium, expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { appDir, chromeProfile, closeAll, configure, launch, tempDir } from './fixtures';
import { captureBrowser, focusApp } from './moodleHarness';
import { MOCK_KEY, startMockProvider } from './mockProvider';
import { HelperClient } from '../../src/platform/windows/helperClient';

test('running ordering stops between moves on application cancel and on a native Escape', async () => {
  test.setTimeout(150000);
  const html = `<!doctype html><title>Cancellation test fixture</title><form id="responseform" aria-label="Quiz"><h3 class="no">Question 1</h3><p>Reverse these numbers.</p><ul id="id_sortable_1" class="sortablelist active">${Array.from({ length: 10 }, (_, i) => `<li id="item${i}">${i + 1}<button type="button" aria-label="Move up" onclick="const p=this.parentElement;if(p.previousElementSibling){p.parentElement.insertBefore(p,p.previousElementSibling);window.moves++}">↑</button></li>`).join('')}</ul></form><script>window.moves=0;</script>`;
  const server = createServer((_req, res) => { res.setHeader('content-type', 'text/html'); res.end(html); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const mock = await startMockProvider(() => JSON.stringify({ answers: [{ field: 'F1', value: [10, 9, 8, 7, 6, 5, 4, 3, 2, 1] }], reason: 'Reverse fixture' }));
  const context = await chromium.launchPersistentContext(chromeProfile('cancel-chrome'), { channel: 'chrome', headless: false, viewport: null });
  try {
    const page = context.pages()[0]!;
    const { app, win } = await launch(tempDir('cancel-apply')); await configure(win, mock.url, MOCK_KEY); await win.getByTestId('back').click();
    const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const mode of ['ipc', 'escape']) {
      await page.goto(address); await captureBrowser(app, page);
      if (!(await win.getByTestId('moodle-read').isVisible())) await win.getByTestId('moodle-panel').locator('summary').click();
      await focusApp(app); await win.getByTestId('moodle-read').click(); await expect(win.getByTestId('moodle-read')).toBeEnabled({ timeout: 35000 });
      await win.getByTestId('moodle-solve').click(); await expect(win.getByTestId('moodle-answer')).toBeVisible();
      await focusApp(app); await win.getByTestId('moodle-apply').click();
      await expect.poll(() => page.evaluate(() => (window as unknown as { moves: number }).moves), { intervals: [30], timeout: 15000 }).toBeGreaterThan(0);
      if (mode === 'ipc') await win.evaluate(() => window.floatai.cancelMoodle());
      else {
        // A second helper sends only a native key: the first helper is busy in MoodleApply and cannot read a command.
        const sender = new HelperClient(join(appDir, 'out', 'helper', 'FloatAIHelper.exe'));
        const before = process.env.FLOATAI_TEST; process.env.FLOATAI_TEST = '1';
        try { await sender.request('testEscape'); } finally { sender.stop(); if (before === undefined) delete process.env.FLOATAI_TEST; else process.env.FLOATAI_TEST = before; }
      }
      await expect(win.getByTestId('moodle-read')).toBeEnabled({ timeout: 10000 });
      await expect(win.getByTestId('moodle-status')).toContainText(/cancelled|отмен/i);
      const moves = await page.evaluate(() => (window as unknown as { moves: number }).moves);
      expect(moves).toBeLessThan(45);
      await new Promise((r) => setTimeout(r, 500));
      expect(await page.evaluate(() => (window as unknown as { moves: number }).moves)).toBe(moves);
    }
  } finally { await closeAll(); await context.close(); await mock.close(); await new Promise<void>((r) => server.close(() => r())); }
});
