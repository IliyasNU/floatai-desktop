/**
 * The real model on synthetic picture and formula questions of the local Moodle stand, through click mode.
 * Uses a COPY of the user's FloatAI profile (settings.json, secrets.json and Local State, which Electron needs to decrypt
 * the key). The key stays encrypted in that copy and in FloatAI's main process; the test never reads it. About 14 requests.
 *
 *   FLOATAI_REAL_PROFILE=%APPDATA%\FloatAI FLOATAI_DESKTOP_MOODLE_URL=http://localhost:8767
 *   FLOATAI_STAND_PROJECT=<docker project> npx playwright test real-moodle
 */
import { chromium, expect, test } from '@playwright/test';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromeProfile, closeAll, launch, quit, tempDir } from './fixtures';
import { captureBrowser } from './moodleHarness';
import { answerState, attempt, backToBrowser, clickText, expected, freshMediaQuiz, matches, nativeClick, openPage, project, url } from './moodleMedia';

const profile = process.env.FLOATAI_REAL_PROFILE ?? '';
const keys = process.env.FLOATAI_REAL_KEYS?.split(',') ?? ['options', 'both', 'many', 'noalt', 'number', 'fraction', 'root', 'nested', 'matrix', 'sum', 'formulaimage', 'similar', 'mixed', 'mathml'];

test('the real model answers synthetic picture and formula questions in click mode', async () => {
  test.skip(!profile || !url || !project, 'Set FLOATAI_REAL_PROFILE, FLOATAI_DESKTOP_MOODLE_URL and FLOATAI_STAND_PROJECT');
  test.setTimeout(900_000);
  const copy = tempDir('real-moodle-profile');
  for (const f of ['settings.json', 'secrets.json', 'Local State']) copyFileSync(join(profile, f), join(copy, f));
  const { cmid, pages } = freshMediaQuiz();
  const browser = await chromium.launchPersistentContext(chromeProfile('real-moodle'), { channel: 'chrome', headless: false, viewport: null });
  const results: Array<{ key: string; status: string; correct: boolean; requests: number }> = [];
  try {
    const page = browser.pages()[0]!; const attemptUrl = await attempt(page, cmid);
    const { app, win } = await launch(copy);
    const state = (await win.evaluate(() => window.floatai.getState())) as { ready: { ok: boolean; reason?: string }; settings: { model: string; baseUrl: string } };
    expect(state.ready, state.ready.reason).toEqual({ ok: true });
    console.log(`provider ${new URL(state.settings.baseUrl).host}, model ${state.settings.model}`);
    await win.evaluate(async () => window.floatai.saveSettings({ moodleClick: true, moodleClickAutoApply: true }));
    if (await win.getByTestId('settings').isVisible()) await win.getByTestId('back').click();
    await captureBrowser(app, page); await backToBrowser(app);
    const logFile = join(copy, 'logs', 'floatai.log');
    const requests = () => existsSync(logFile) ? (readFileSync(logFile, 'utf8').match(/moodle request start/g) ?? []).length : 0;
    for (const key of keys) {
      await openPage(page, attemptUrl, pages[key]!);
      await win.evaluate(() => { document.querySelector('[data-testid=moodle-status]')!.textContent = ''; });
      const before = requests();
      await nativeClick(app, clickText[key]!);
      await expect.poll(async () => (await win.getByTestId('moodle-status').textContent()) ?? '', { timeout: 150_000 }).toMatch(/Ответ применён|Ответ не применён|Применение остановлено|Действие отменено/);
      const status = (await win.getByTestId('moodle-status').textContent()) ?? '';
      const correct = matches(await answerState(page), expected[key]!);
      results.push({ key, status, correct, requests: requests() - before });
      console.log(`${key}: ${correct ? 'correct' : 'NOT correct'} · ${status}`);
    }
    await quit(app);
    const log = readFileSync(logFile, 'utf8');
    expect(log).not.toMatch(/Bearer|Authorization/);
    expect(log).not.toMatch(/\b(sk|gsk|xai|AIza)[-_A-Za-z0-9]{12,}/);
    expect(results.every((r) => r.requests <= 1)).toBe(true);
  } finally {
    writeFileSync(join(__dirname, '../../test-results/real-moodle.json'), JSON.stringify(results, null, 1));
    await closeAll(); await browser.close();
  }
});
