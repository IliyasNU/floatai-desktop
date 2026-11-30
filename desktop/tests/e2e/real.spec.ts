/**
 * A few requests to the real provider the user configured in their own FloatAI profile. The key stays in that profile
 * (encrypted) and in FloatAI's main process; the test never reads it. About 5 requests.
 *
 *   FLOATAI_REAL_PROFILE=%APPDATA%\FloatAI FLOATAI_APP_EXE=...\FloatAI.exe npx playwright test real
 * Quit FloatAI from the tray first: only one copy can use a profile.
 */
import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { closeAll, launch, quit, tempDir } from './fixtures';

type Hooks = { __floatai: Record<string, (...a: unknown[]) => unknown> & { helper: { request(c: string, a?: object, ms?: number): Promise<Record<string, unknown>> } } };

const profile = process.env.FLOATAI_REAL_PROFILE ?? '';

/** The log of this run holds events only: no question text, no key, no authorization header. */
function checkLog(file: string, start: number, question: RegExp): void {
  const log = readFileSync(file, 'utf8').slice(start);
  expect(log).toContain('request end ok=true');
  expect(log).not.toMatch(question);
  expect(log).not.toMatch(/Bearer|Authorization/);
  expect(log).not.toMatch(/\b(sk|gsk|xai|AIza)[-_A-Za-z0-9]{12,}/);
}

test.describe('real provider', () => {
  test.skip(!profile, 'Set FLOATAI_REAL_PROFILE to a FloatAI profile with a saved key');
  test.setTimeout(240_000);
  test.afterEach(async () => {
    await closeAll();
  });

  test('connection, streamed text answers with a follow-up, and stop', async () => {
    const logFile = join(profile, 'logs', 'floatai.log');
    const logStart = existsSync(logFile) ? readFileSync(logFile, 'utf8').length : 0;
    const { app, win } = await launch(profile);
    const state = (await win.evaluate(() => window.floatai.getState())) as { ready: { ok: boolean; reason?: string }; settings: { model: string; baseUrl: string } };
    expect(state.ready, state.ready.reason).toEqual({ ok: true });
    console.log(`provider ${new URL(state.settings.baseUrl).host}, model ${state.settings.model}`);

    // 1. connection test
    if (!(await win.getByTestId('settings').isVisible())) await win.getByTestId('open-settings').click();
    await win.getByTestId('test-connection').click();
    await expect(win.getByTestId('test-result')).toContainText('Подключение работает', { timeout: 60_000 });
    await win.getByTestId('back').click();
    await win.getByTestId('new-chat').click();

    // 2–3. streamed answer and a follow-up that needs the first turn
    await win.getByTestId('input').fill('Сколько будет 17 × 23? Ответь только числом.');
    await win.getByTestId('send').click();
    await expect(win.getByTestId('copy-answer').last()).toBeVisible({ timeout: 90_000 });
    await expect(win.getByTestId('answer').last()).toContainText('391');
    await win.getByTestId('input').fill('Прибавь к этому числу 9. Ответь только числом.');
    await win.getByTestId('send').click();
    await expect(win.getByTestId('copy-answer').last()).toBeVisible({ timeout: 90_000 });
    await expect(win.getByTestId('answer').last()).toContainText('400');

    // 4. stop a long answer while it streams
    await win.getByTestId('input').fill('Напиши связный рассказ о море примерно на 300 слов.');
    await win.getByTestId('send').click();
    await expect(win.getByTestId('stop')).toBeVisible();
    await expect.poll(async () => (await win.getByTestId('answer').last().innerText()).length, { timeout: 60_000 }).toBeGreaterThan(40);
    await win.getByTestId('stop').click();
    await expect(win.getByTestId('stopped')).toBeVisible();

    await quit(app);
    checkLog(logFile, logStart, /17 × 23|рассказ/);
  });

  test('a question shown in another program, sent as a screen area; the answer goes into that program\'s field', async () => {
    const logFile = join(profile, 'logs', 'floatai.log');
    const logStart = existsSync(logFile) ? readFileSync(logFile, 'utf8').length : 0;
    const { app, win } = await launch(profile);
    if (await win.getByTestId('settings').isVisible()) await win.getByTestId('back').click();
    const dir = tempDir('real-target');
    const form = spawn('powershell.exe', ['-STA', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(__dirname, 'targetApp.ps1'), '-Dir', dir], { stdio: 'ignore' });
    try {
      const stateFile = join(dir, 'state.json');
      await expect.poll(() => existsSync(stateFile), { timeout: 30_000 }).toBe(true);
      const read = () => JSON.parse(readFileSync(stateFile, 'utf8').replace(/^\s+/, '')) as { hwnd: string; answer: string; submitted: number; focused: string; done: number };
      // let the form settle and put the caret into its answer field, as the system tests do
      writeFileSync(join(dir, 'commands.txt'), 'focus answer', 'utf8');
      await expect.poll(() => read().done, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
      expect(read().focused).toBe('answer');
      const hwnd = read().hwnd;
      await app.evaluate((_e, h) => (globalThis as unknown as Hooks).__floatai.helper.request('activate', { hwnd: h }), hwnd);
      await app.evaluate(() => (globalThis as unknown as Hooks).__floatai.onToggle!());
      await expect(win.getByTestId('target')).toContainText('Поле:');
      await win.getByTestId('new-chat').click();

      const overlay = app.waitForEvent('window', (p) => p.url().endsWith('capture.html'));
      void app.evaluate(() => (globalThis as unknown as Hooks).__floatai.onArea!());
      const page = await overlay;
      await page.waitForFunction(() => (document.getElementById('shot') as HTMLImageElement).src.startsWith('data:'));
      // the test form sits at (80, 80) and is 520 × 360; take its upper part with the question
      await page.mouse.move(80, 80);
      await page.mouse.down();
      await page.mouse.move(400, 160, { steps: 3 });
      await page.mouse.move(600, 180, { steps: 3 });
      await page.mouse.up();
      await expect(win.getByTestId('pending').locator('img')).toBeVisible();
      await win.getByTestId('input').fill('Ответь на вопрос с картинки. Напиши только правильный вариант, одной цифрой, без других слов.');
      await win.getByTestId('send').click();
      await expect(win.getByTestId('copy-answer').last()).toBeVisible({ timeout: 90_000 });
      const answer = (await win.getByTestId('answer').last().innerText()).trim();
      console.log(`image answer: ${answer}`);
      expect(answer).toContain('4');
      await win.getByTestId('insert-answer').last().click();
      await expect(win.getByTestId('toast')).toContainText('Ответ вставлен');
      await expect.poll(() => read().answer).toBe(answer);
      expect(read().submitted).toBe(0);
    } finally {
      form.kill();
    }
    await quit(app);
    checkLog(logFile, logStart, /картинки/);
  });
});
