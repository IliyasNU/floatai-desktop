import { chromium, expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromeProfile, closeAll, configure, launch, tempDir } from './fixtures';
import { captureBrowser, focusApp } from './moodleHarness';
import { HTTP_500, MOCK_KEY, startMockProvider } from './mockProvider';
import { mediaReply, type Verdict } from './mediaMock';
import { attempt, backToBrowser, centreOf, clickText, expectAnswer, expectUnanswered, freshMediaQuiz, nativeClick, nextAndBack, openPage, project, replaceFormula, uiaTree, url, type Hooks } from './moodleMedia';
import { walk } from '../../src/core/moodle';

// Real Moodle 4.5 stand, real Chrome, the built Electron app and its UI Automation helper. Only the AI provider is a mock.
// FLOATAI_DESKTOP_MOODLE_URL=http://localhost:<port> and FLOATAI_STAND_PROJECT=<docker project of that stand>.
const essay = 'Clear explanations make difficult ideas easier.\nExamples help readers understand.';
async function expectSaved(page: Page, attemptUrl: URL, n: number, key: string): Promise<void> {
  await nextAndBack(page, attemptUrl, n);
  await expectAnswer(page, key);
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

test('click mode answers picture and formula questions from one click each, never shows the window and blocks stale pictures', async () => {
  test.skip(!url || !project, 'Set FLOATAI_DESKTOP_MOODLE_URL and FLOATAI_STAND_PROJECT'); test.setTimeout(900000);
  const { cmid, pages } = freshMediaQuiz();
  const verdicts: Verdict[] = [];
  let delay = 0, override: ((key: string) => string | undefined) | undefined;
  const mock = await startMockProvider((body) => mediaReply(body, verdicts, override), () => delay);
  const completions = () => mock.requests.filter((r) => r.path.includes('completions')).length;
  const browser = await chromium.launchPersistentContext(chromeProfile('media-click'), { channel: 'chrome', headless: false, viewport: null });
  const log: string[] = [];
  try {
    const page = browser.pages()[0]!; const attemptUrl = await attempt(page, cmid);
    const { app, win } = await launch(tempDir('media-click'));
    await configure(win, mock.url, MOCK_KEY);
    await win.getByTestId('moodle-click-mode').click(); await expect(win.getByTestId('moodle-click-mode')).toBeChecked();
    await win.getByTestId('moodle-click-auto').click(); await expect(win.getByTestId('moodle-click-auto')).toBeChecked();
    await win.getByTestId('back').click();
    await captureBrowser(app, page);
    await backToBrowser(app);
    await app.evaluate(({ BrowserWindow }) => { const s = globalThis as unknown as { shows: number }; s.shows = 0; BrowserWindow.getAllWindows()[0]!.on('show', () => s.shows++); });
    const status = win.getByTestId('moodle-status');
    /** One native click on the question text; waits for the final status and checks that at most one request was sent. */
    const click = async (key: string, during?: () => Promise<void>): Promise<string> => {
      await win.evaluate(() => { document.querySelector('[data-testid=moodle-status]')!.textContent = ''; });
      const before = completions();
      await nativeClick(app, clickText[key]!);
      if (during) { await expect.poll(completions, { timeout: 30000 }).toBe(before + 1); await during(); }
      await expect.poll(async () => (await status.textContent()) ?? '', { timeout: 90000 }).toMatch(/Ответ применён|Ответ не применён|Применение остановлено|Действие отменено|Вопрос|Не удалось|нет текста/);
      const text = (await status.textContent()) ?? '';
      expect(completions() - before, `${key}: one click, at most one request`).toBeLessThanOrEqual(1);
      log.push(`${key}: ${text} (requests ${completions() - before})`);
      return text;
    };
    for (const key of Object.keys(clickText)) {
      const n = pages[key]!;
      await openPage(page, attemptUrl, n);
      if (key === 'options') {
        // A picture that changes while the answer is pending must block the write.
        delay = 2500;
        const text = await click(key, async () => { await page.locator('.que .answer img').nth(2).evaluate((im) => { (im as HTMLElement).style.filter = 'invert(1)'; }); });
        delay = 0; expect(text).toContain('изменилось'); await expectUnanswered(page, key);
        await openPage(page, attemptUrl, n);
      }
      if (key === 'fraction') {
        // So must a formula that is replaced while the answer is pending.
        delay = 2500;
        const text = await click(key, async () => { await replaceFormula(page, 0, String.raw`\frac{x+2}{x-1}`); });
        delay = 0; expect(text).toMatch(/изменил/); await expectUnanswered(page, key);
        await openPage(page, attemptUrl, n);
      }
      if (key === 'number') {
        override = () => HTTP_500;
        const text = await click(key); override = undefined;
        expect(text).toContain('Ответ не применён'); await expectUnanswered(page, key);
      }
      if (key === 'formulaimage') {
        override = () => JSON.stringify({ answers: null, reason: 'Image unreadable' });
        const text = await click(key); override = undefined;
        expect(text).toContain('Ответ не применён: Image unreadable'); await expectUnanswered(page, key);
      }
      if (key === 'similar') {
        // A new click while the answer is pending cancels it; the new click itself does not start a second request.
        delay = 2500;
        const text = await click(key, async () => { await nativeClick(app, clickText[key]!); });
        delay = 0; expect(text).toMatch(/Ответ не применён|Действие отменено/); await expectUnanswered(page, key);
        await page.waitForTimeout(1500);
        await openPage(page, attemptUrl, n);
      }
      let during: (() => Promise<void>) | undefined;
      if (key === 'long') {
        // Scrolling alone while waiting does not cancel; the pictures are captured again in place before writing.
        delay = 2500;
        during = async () => { await app.evaluate(async () => (globalThis as unknown as Hooks).__floatai.helper.request('testClick', { x: 700, y: 700, wheel: -360 })); await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0); };
      }
      if (key === 'cond') {
        // The mouse pointer over a picture is not part of its capture.
        delay = 2500;
        const at = await centreOf(app, (nd) => nd.type === 'Image' && nd.name === 'diagram');
        during = async () => { await app.evaluate(async (_e, p) => (globalThis as unknown as Hooks).__floatai.helper.request('testClick', { ...p, moveOnly: true }), at); };
      }
      const text = await click(key, during); delay = 0;
      expect(text, `${key}: ${JSON.stringify(verdicts.at(-1))}`).toContain('Ответ применён');
      expect(verdicts.at(-1), key).toMatchObject({ key, ok: true });
      await expectAnswer(page, key);
      await expectSaved(page, attemptUrl, n, key);
    }
    expect(verdicts.filter((v) => !v.ok && v.note !== 'override')).toEqual([]);
    expect(completions()).toBe(Object.keys(clickText).length + 5);
    expect(await app.evaluate(({ BrowserWindow }) => ({ visible: BrowserWindow.getAllWindows()[0]!.isVisible(), shows: (globalThis as unknown as { shows: number }).shows }))).toEqual({ visible: false, shows: 0 });
  } finally {
    writeFileSync(join(__dirname, '../../test-results/media-click.json'), JSON.stringify({ log, verdicts }, null, 1));
    await closeAll(); await browser.close(); await mock.close();
  }
});

test('the manual panel prepares, previews and applies pictures, formulas and option areas', async () => {
  test.skip(!url || !project, 'Set FLOATAI_DESKTOP_MOODLE_URL and FLOATAI_STAND_PROJECT'); test.setTimeout(400000);
  const { cmid, pages } = freshMediaQuiz();
  const verdicts: Verdict[] = [];
  const mock = await startMockProvider((body) => mediaReply(body, verdicts));
  const browser = await chromium.launchPersistentContext(chromeProfile('media-manual'), { channel: 'chrome', headless: false, viewport: null });
  try {
    const page = browser.pages()[0]!; const attemptUrl = await attempt(page, cmid);
    const { app, win } = await launch(tempDir('media-manual'));
    await configure(win, mock.url, MOCK_KEY); await win.getByTestId('back').click();
    for (const [key, count] of [['both', 5], ['similar', 4], ['noalt', 2], ['mixed', 3]] as const) {
      const n = pages[key]!;
      await openPage(page, attemptUrl, n);
      await captureBrowser(app, page);
      if (!(await win.getByTestId('moodle-read').isVisible())) await win.getByTestId('moodle-panel').locator('summary').click();
      await focusApp(app); await win.getByTestId('moodle-read').click(); await expect(win.getByTestId('moodle-read')).toBeEnabled({ timeout: 35000 });
      await expect(win.getByTestId('moodle-solve')).toBeDisabled();
      if (key === 'both') {
        // A small foreign window over a picture's corner is refused before any request.
        const rect = [...walk(await uiaTree(app))].find((nd) => nd.type === 'Image' && nd.name === 'Option picture')!.rect!;
        await app.evaluate(({ BrowserWindow, screen }, r) => {
          const dip = screen.screenToDipRect(null, { x: Math.round(r.x + r.width - 18), y: Math.round(r.y + 2), width: 14, height: 14 });
          // An ordinary window shown without activation. A non-activatable one (WS_EX_NOACTIVATE) made Windows hand the
          // foreground to the taskbar when the chat window hid, which is a test artefact, not a page cover.
          const overlay = new BrowserWindow({ ...dip, frame: false, show: false, alwaysOnTop: true, skipTaskbar: true, backgroundColor: '#ff0000' });
          (globalThis as unknown as { testCover: Electron.BrowserWindow }).testCover = overlay; overlay.showInactive();
        }, rect);
        try {
          await focusApp(app); await win.getByTestId('moodle-prepare').click(); await expect(win.getByTestId('moodle-prepare')).toBeEnabled({ timeout: 60000 });
          await expect(win.getByTestId('moodle-status')).toContainText('image_occluded'); expect(mock.requests.filter((r) => r.path.includes('completions'))).toHaveLength(0);
        } finally { await app.evaluate(() => (globalThis as unknown as { testCover: Electron.BrowserWindow }).testCover.destroy()); }
        // An element of the page itself over the same corner is refused too. Z-order cannot see it; the hit-test grid
        // does, because each of its points waits for Chrome's own hit test instead of reading Chrome's cache.
        await page.evaluate(() => {
          const r = [...document.querySelectorAll('img')].find((im) => im.alt === 'Option picture')!.getBoundingClientRect();
          const cover = document.createElement('div'); cover.id = 'floatai-test-cover';
          cover.style.cssText = `position:fixed;left:${r.right - 14}px;top:${r.top}px;width:14px;height:14px;background:#f00;z-index:10000`;
          document.body.append(cover);
        });
        try {
          await focusApp(app); await win.getByTestId('moodle-prepare').click(); await expect(win.getByTestId('moodle-prepare')).toBeEnabled({ timeout: 60000 });
          await expect(win.getByTestId('moodle-status')).toContainText('image_occluded'); expect(mock.requests.filter((r) => r.path.includes('completions'))).toHaveLength(0);
        } finally { await page.evaluate(() => document.getElementById('floatai-test-cover')?.remove()); }
      }
      await focusApp(app); await win.getByTestId('moodle-prepare').click(); await expect(win.getByTestId('moodle-prepare')).toBeEnabled({ timeout: 60000 });
      await expect(win.getByTestId('moodle-image'), (await win.getByTestId('moodle-status').textContent()) ?? '').toHaveCount(count);
      const captions = await win.locator('figcaption').allTextContents();
      if (key === 'similar') expect(captions.map((c) => c.split(' · ').slice(1, 3).join(' · '))).toEqual(['Formula M1 · F1, option 1 (a.)', 'Formula M2 · F1, option 2 (b.)', 'Formula M3 · F1, option 3 (c.)', 'Formula M4 · F1, option 4 (d.)']);
      await win.getByTestId('moodle-solve').click(); await expect(win.getByTestId('moodle-answer')).toBeVisible();
      expect(verdicts.at(-1), key).toMatchObject({ key, ok: true });
      if (key === 'mixed') {
        // A formula changed after the answer blocks the write in the manual panel too.
        await replaceFormula(page, 1, 'a^3');
        await focusApp(app); await win.getByTestId('moodle-apply').click(); await expect(win.getByTestId('moodle-read')).toBeEnabled({ timeout: 60000 });
        await expect(win.getByTestId('moodle-status')).toContainText('изменил');
        await expect(page.locator('.que input[type=text]')).toHaveValue('');
        continue;
      }
      await focusApp(app); await win.getByTestId('moodle-apply').click(); await expect(win.getByTestId('moodle-read')).toBeEnabled({ timeout: 60000 });
      expect(await win.getByTestId('moodle-status').textContent()).toContain('Готово:');
      await expectAnswer(page, key);
      await expectSaved(page, attemptUrl, n, key);
    }
    expect(mock.requests.filter((r) => r.path.includes('completions'))).toHaveLength(4);
  } finally { await closeAll(); await browser.close(); await mock.close(); }
});
