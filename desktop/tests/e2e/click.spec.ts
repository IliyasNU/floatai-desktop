import { chromium, expect, test, type ElectronApplication } from '@playwright/test';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { captureBrowser } from './moodleHarness';
import { chromeProfile, closeAll, configure, launch, tempDir } from './fixtures';
import { MOCK_KEY, startMockProvider } from './mockProvider';
import { walk, type UiaNode } from '../../src/core/moodle';

type Hooks = { __floatai: { getTarget(): { snapshot: { window: { hwnd: string } } }; helper: { request<T>(cmd: string, args?: object): Promise<T> } } };
async function nativeClick(app: ElectronApplication, text: string): Promise<void> {
  const tree = await app.evaluate(async () => {
    const h = (globalThis as unknown as Hooks).__floatai, hwnd = h.getTarget().snapshot.window.hwnd;
    await h.helper.request('activate', { hwnd });
    return h.helper.request<{ tree: UiaNode }>('dumpTree', { hwnd, maxDepth: 35, maxNodes: 2000 });
  });
  const r = [...walk(tree.tree)].find((n) => n.name === text)!.rect!;
  await app.evaluate(async (_e, p) => (globalThis as unknown as Hooks).__floatai.helper.request('testClick', p), { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
}
test('native question clicks work across navigation, cancel stale replies and stop when disabled', async () => {
  test.setTimeout(150000);
  const server = createServer((_req, res) => { res.setHeader('content-type', 'text/html'); res.end('<!doctype html><title>Desktop click fixture</title><form id="responseform" aria-label="Quiz"><h3 class="no">Question 1</h3><p>Click this question.</p><label><input id="q1:1_answer0" type="radio" name="q">Mars</label><label><input id="q1:1_answer1" type="radio" name="q">Venus</label><p>Cancel pending answer.</p></form>'); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  let delay = false;
  const mock = await startMockProvider(() => JSON.stringify({ answers: [{ field: 'F1', value: '1' }], reason: 'Fixture' }), () => delay ? 1500 : 0);
  const context = await chromium.launchPersistentContext(chromeProfile('click-chrome'), { channel: 'chrome', headless: false, viewport: null });
  try {
    const page = context.pages()[0]!; const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; await page.goto(url);
    const { app, win } = await launch(tempDir('click'));
    await configure(win, mock.url, MOCK_KEY);
    await win.getByTestId('moodle-click-mode').check(); await win.getByTestId('moodle-click-auto').check();
    await expect(win.getByTestId('moodle-click-auto')).toBeChecked(); await win.getByTestId('back').click();
    await captureBrowser(app, page);
    await nativeClick(app, 'Click this question.');
    await expect(page.locator('[id="q1:1_answer0"]')).toBeChecked({ timeout: 15000 });
    await page.goto(`${url}/next`);
    await nativeClick(app, 'Click this question.');
    await expect(page.locator('[id="q1:1_answer0"]')).toBeChecked({ timeout: 15000 });
    expect(mock.requests).toHaveLength(2);
    // A harmless click on an option's label must not send a question.
    await nativeClick(app, 'Venus');
    await new Promise((r) => setTimeout(r, 700)); expect(mock.requests).toHaveLength(2);
    await page.reload(); delay = true;
    await nativeClick(app, 'Click this question.');
    await expect.poll(() => mock.requests.length).toBe(3);
    await nativeClick(app, 'Cancel pending answer.');
    await new Promise((r) => setTimeout(r, 1800));
    await expect(page.locator('[id="q1:1_answer0"]')).not.toBeChecked();
    expect(mock.requests).toHaveLength(3); delay = false;
    await win.evaluate(async () => window.floatai.saveSettings({ moodleClick: false }));
    await page.reload(); await nativeClick(app, 'Click this question.');
    await new Promise((r) => setTimeout(r, 700)); expect(mock.requests).toHaveLength(3);
  } finally { delay = false; await closeAll(); await context.close(); await mock.close(); await new Promise<void>((r) => server.close(() => r())); }
});
