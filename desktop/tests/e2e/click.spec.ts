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
    await win.getByTestId('moodle-click-mode').click(); await expect(win.getByTestId('moodle-click-mode')).toBeChecked(); await win.getByTestId('moodle-click-auto').click(); await expect(win.getByTestId('moodle-click-auto')).toBeChecked();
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


test('image clicks prepare and apply without revealing chat, including failures and unsupported questions', async () => {
  test.setTimeout(150000);
  const picture = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="90" height="90"><rect width="90" height="90" fill="yellow"/><circle cx="45" cy="45" r="24" fill="black"/></svg>').toString('base64');
  const server = createServer((req, res) => {
    const fail = req.url === '/error', unsupported = req.url === '/unsupported';
    res.setHeader('content-type', 'text/html');
    res.end(`<!doctype html><title>Click image fixture</title><style>body{min-height:2000px}form{margin-top:200px}</style><form id="responseform" aria-label="Quiz"><h3 class="no">Question 1</h3><p>Choose the picture.${fail ? ' [error500]' : ''}</p>${unsupported ? '<button type="button">Unsupported widget</button>' : `<input id="q1:1_answer0" type="radio" name="q"><label id="q1:1_answer0_label" for="q1:1_answer0">a.<img alt="First option" src="${picture}"></label><input id="q1:1_answer1" type="radio" name="q"><label id="q1:1_answer1_label" for="q1:1_answer1">b.<img alt="Second option" src="${picture}"></label>`}</form>`);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const mock = await startMockProvider(() => JSON.stringify({ answers: [{ field: 'F1', value: '2' }], reason: 'Picture fixture' }), () => 2500);
  const browser = await chromium.launchPersistentContext(chromeProfile('auto-image'), { channel: 'chrome', headless: false, viewport: null });
  try {
    const page = browser.pages()[0]!; const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await page.goto(url);
    const { app, win } = await launch(tempDir('auto-image'));
    await configure(win, mock.url, MOCK_KEY); await win.getByTestId('moodle-click-mode').click(); await expect(win.getByTestId('moodle-click-mode')).toBeChecked(); await win.getByTestId('moodle-click-auto').click(); await expect(win.getByTestId('moodle-click-auto')).toBeChecked(); await win.getByTestId('back').click();
    await captureBrowser(app, page);
    await app.evaluate(({ BrowserWindow }) => { const state = globalThis as unknown as { imageReveals: number }; state.imageReveals = 0; BrowserWindow.getAllWindows()[0]!.on('show', () => state.imageReveals++); });
    await nativeClick(app, 'Choose the picture.');
    await expect.poll(() => mock.requests.length).toBe(1);
    // A click on the page outside the attempt form (here 100 px above it) does not cancel the pending answer.
    const formRect = await app.evaluate(async () => {
      const h = (globalThis as unknown as Hooks).__floatai, hwnd = h.getTarget().snapshot.window.hwnd;
      const t = await h.helper.request<{ tree: UiaNode }>('dumpTree', { hwnd, maxDepth: 35, maxNodes: 2000 });
      const find = (n: UiaNode): UiaNode | undefined => n.aid === 'responseform' ? n : (n.children ?? []).map(find).find(Boolean);
      return find(t.tree)!.rect!;
    });
    await app.evaluate(async (_e, p) => (globalThis as unknown as Hooks).__floatai.helper.request('testClick', p), { x: Math.round(formRect.x + 20), y: Math.round(formRect.y - 100) });
    await app.evaluate(async () => (globalThis as unknown as Hooks).__floatai.helper.request('testClick', { x: 350, y: 550, wheel: -120 }));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await expect.poll(async () => `${await page.locator('[id="q1:1_answer1"]').isChecked()}:${await win.getByTestId('moodle-status').textContent()}`, { timeout: 30000 }).toMatch(/^true:/);
    expect(mock.requests).toHaveLength(1);
    const content = mock.requests[0]!.body!.messages!.at(-1)!.content as Array<{type: string; text?: string}>;
    expect(content.filter(p => p.type === 'image_url')).toHaveLength(2);
    expect(JSON.stringify(content)).toContain('F1, option 2');
    await page.goto(url + '/error'); await nativeClick(app, 'Choose the picture. [error500]');
    await expect(win.getByTestId('moodle-status')).toContainText('Ответ не применён', { timeout: 30000 });
    await expect(page.locator('input:checked')).toHaveCount(0);
    expect(mock.requests).toHaveLength(2);
    await page.goto(url + '/unsupported'); await nativeClick(app, 'Choose the picture.');
    await expect(win.getByTestId('moodle-status')).toContainText('Нет поддерживаемых полей', { timeout: 15000 });
    expect(mock.requests).toHaveLength(2);
    expect(await app.evaluate(({ BrowserWindow }) => ({ visible: BrowserWindow.getAllWindows()[0]!.isVisible(), reveals: (globalThis as unknown as { imageReveals: number }).imageReveals }))).toEqual({ visible: false, reveals: 0 });
  } finally { await closeAll(); await browser.close(); await mock.close(); await new Promise<void>((r) => server.close(() => r())); }
});
