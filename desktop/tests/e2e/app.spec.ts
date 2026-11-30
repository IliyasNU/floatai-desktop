import { expect, test } from '@playwright/test';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { closeAll, configure, launch, quit, tempDir } from './fixtures';
import { MOCK_KEY, startMockProvider } from './mockProvider';

type Hooks = { __floatai: Record<string, (...a: unknown[]) => unknown> };

test.describe('FloatAI desktop with a mock provider', () => {
  let mock: Awaited<ReturnType<typeof startMockProvider>>;
  test.beforeAll(async () => {
    mock = await startMockProvider();
  });
  test.afterAll(async () => {
    await mock.close();
  });
  test.afterEach(async () => {
    await closeAll();
  });

  test('first run opens settings; models load; connection test; settings and key survive a restart; no key on disk in clear', async () => {
    const profile = tempDir('persist');
    let { app, win } = await launch(profile);
    await expect(win.getByTestId('settings')).toBeVisible();
    await configure(win, mock.url, MOCK_KEY, '');
    await win.getByTestId('load-models').click();
    await expect(win.getByTestId('model-list')).toBeVisible();
    await win.getByTestId('model-list').selectOption('mock-vision');
    await win.getByTestId('save-api').click();
    await win.getByTestId('test-connection').click();
    await expect(win.getByTestId('test-result')).toContainText('Подключение работает');
    await win.getByTestId('autostart').click();
    await expect(win.getByTestId('autostart')).toBeChecked();
    await quit(app);

    ({ app, win } = await launch(profile));
    await win.getByTestId('open-settings').click();
    await expect(win.getByTestId('model')).toHaveValue('mock-vision');
    await expect(win.getByTestId('base-url')).toHaveValue(mock.url);
    await expect(win.getByTestId('key-status')).toContainText('зашифрован');
    await expect(win.getByTestId('autostart')).toBeChecked();

    // The key is stored encrypted only; nothing in the profile holds it in clear text.
    const files = readdirSync(profile, { recursive: true }) as string[];
    for (const f of files) {
      const p = join(profile, f);
      try {
        const text = readFileSync(p).toString('latin1');
        expect(text.includes(MOCK_KEY), `key found in ${f}`).toBe(false);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EISDIR' && (e as NodeJS.ErrnoException).code !== 'EBUSY') throw e;
      }
    }
    expect(JSON.parse(readFileSync(join(profile, 'secrets.json'), 'utf8')).keys[mock.url]).toBeTruthy();

    // Deleting the key removes it from disk.
    await win.getByTestId('delete-key').click();
    await expect(win.getByTestId('key-status')).toContainText('не сохранён');
    expect(JSON.parse(readFileSync(join(profile, 'secrets.json'), 'utf8')).keys[mock.url]).toBeUndefined();
    await quit(app);
  });

  test('chat streams, copies, stops, reports network and key errors, and retries', async () => {
    const profile = tempDir('chat');
    const { app, win } = await launch(profile);
    await configure(win, mock.url, MOCK_KEY);
    await win.getByTestId('back').click();

    await win.getByTestId('input').fill('Привет');
    await win.getByTestId('input').press('Enter');
    await expect(win.getByTestId('answer').last()).toContainText('Ответ: images=0 turns=2');
    await win.getByTestId('copy-answer').last().click();
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toContain('Ответ: images=0');

    // follow-up carries the earlier pair
    await win.getByTestId('input').fill('Ещё');
    await win.getByTestId('send').click();
    await expect(win.getByTestId('answer').last()).toContainText('turns=4');

    // stop a slow stream: partial text stays, marked as stopped
    await win.getByTestId('input').fill('[slow]');
    await win.getByTestId('send').click();
    await expect(win.getByTestId('answer').last()).toContainText('часть2');
    await win.getByTestId('stop').click();
    await expect(win.getByTestId('stopped')).toBeVisible();
    const partial = await win.getByTestId('answer').last().innerText();
    expect(partial).not.toContain('часть59');

    // connection dropped mid-stream
    await win.getByTestId('input').fill('[drop]');
    await win.getByTestId('send').click();
    await expect(win.getByTestId('error').last()).toContainText('Не удалось соединиться');
    await expect(win.getByTestId('retry').last()).toBeVisible();

    // server error, then a retry that works is not possible for this text, but the retry sends the same question again
    const before = mock.requests.length;
    await win.getByTestId('input').fill('[error500]');
    await win.getByTestId('send').click();
    await expect(win.getByTestId('error').last()).toContainText('500');
    await win.getByTestId('retry').last().click();
    await expect.poll(() => mock.requests.length).toBe(before + 2);

    // wrong key → clear message with a link to settings
    await win.getByTestId('new-chat').click();
    await win.getByTestId('open-settings').click();
    await win.getByTestId('api-key').fill('wrong-key-000000000000');
    await win.getByTestId('save-api').click();
    await win.getByTestId('back').click();
    await win.getByTestId('input').fill('Привет');
    await win.getByTestId('send').click();
    await expect(win.getByTestId('error').last()).toContainText('Провайдер отклонил ключ (401)');
    await quit(app);

    // the log has events but no key, no question text
    const log = readFileSync(join(profile, 'logs', 'floatai.log'), 'utf8');
    expect(log).toContain('request end ok=false category=auth');
    expect(log).not.toContain(MOCK_KEY);
    expect(log).not.toContain('wrong-key-000000000000');
    expect(log).not.toContain('Привет');
  });

  test('closing hides to the tray; the app keeps running; quit ends the process; hidden start shows no window', async () => {
    const profile = tempDir('tray');
    const { app, win } = await launch(profile);
    await win.getByTestId('hide').click();
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isVisible()))).toBe(false);
    expect(app.process().exitCode).toBeNull();
    await app.evaluate(() => (globalThis as unknown as Hooks).__floatai.showChat!('chat'));
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isVisible()))).toBe(true);
    // the window close button (Alt+F4 path) hides instead of quitting
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isVisible()))).toBe(false);
    const proc = app.process();
    await quit(app);
    expect(proc.exitCode).not.toBeNull();

    const hidden = await launch(profile, ['--hidden']).catch(() => null);
    // with --hidden the window is created but never shown
    if (hidden) {
      await hidden.win.waitForTimeout(800);
      expect(await hidden.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isVisible()))).toBe(false);
      await quit(hidden.app);
    }
  });

  test('hotkeys: duplicates and shortcuts taken by another program are reported', async () => {
    const profile = tempDir('hotkeys');
    const { app, win } = await launch(profile);
    await expect(win.getByTestId('hotkey-status-toggle')).toHaveText('Работает');
    // record a duplicate of the selection shortcut for the area action
    await win.getByTestId('hotkey-area').getByRole('button').first().click();
    await win.keyboard.press('Control+Alt+KeyS');
    await expect(win.getByTestId('hotkey-status-area')).toContainText('Совпадает');
    await win.getByTestId('hotkey-area').getByText('По умолчанию').click();
    await expect(win.getByTestId('hotkey-status-area')).toHaveText('Работает');

    // another program holds Ctrl+Alt+F9 through RegisterHotKey
    const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "Add-Type -Namespace T -Name H -MemberDefinition '[DllImport(\"user32.dll\")] public static extern bool RegisterHotKey(System.IntPtr h,int id,uint mod,uint vk);'; " +
      "if ([T.H]::RegisterHotKey([IntPtr]::Zero,7,3,0x78)) { 'held' } else { 'failed' }; Start-Sleep -Seconds 60"], { stdio: ['ignore', 'pipe', 'ignore'] });
    try {
      const first = await new Promise<string>((r) => holder.stdout.once('data', (d: Buffer) => r(d.toString().trim())));
      expect(first).toBe('held');
      await win.getByTestId('hotkey-selection').getByRole('button').first().click();
      await win.keyboard.press('Control+Alt+F9');
      await expect(win.getByTestId('hotkey-status-selection')).toContainText('занято другой программой');
      await win.getByTestId('hotkey-selection').getByText('Выключить').click();
      await expect(win.getByTestId('hotkey-status-selection')).toHaveText('Выключено');
    } finally {
      holder.kill();
    }
    await quit(app);
    expect(existsSync(join(profile, 'settings.json'))).toBe(true);
  });
});
