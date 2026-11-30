/**
 * Checks that need the installed app and the real system: the Windows "Run" entry for autostart and a real key press
 * of the global shortcut. Runs only with FLOATAI_APP_EXE set, and leaves the registry as it found it.
 */
import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { closeAll, launch, quit, tempDir } from './fixtures';

const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';

function runEntry(): string | null {
  try {
    return execFileSync('reg', ['query', RUN_KEY, '/v', 'FloatAI'], { encoding: 'utf8' });
  } catch {
    return null;
  }
}

/** Presses Ctrl+Alt+Q at the operating system level, like a user would. */
function pressToggle(): void {
  const script =
    "Add-Type -Namespace K -Name B -MemberDefinition '[DllImport(\"user32.dll\")] public static extern void keybd_event(byte vk, byte scan, uint flags, System.UIntPtr extra);'; " +
    '[K.B]::keybd_event(0x11,0,0,[UIntPtr]::Zero); [K.B]::keybd_event(0x12,0,0,[UIntPtr]::Zero); [K.B]::keybd_event(0x51,0,0,[UIntPtr]::Zero); ' +
    '[K.B]::keybd_event(0x51,0,2,[UIntPtr]::Zero); [K.B]::keybd_event(0x12,0,2,[UIntPtr]::Zero); [K.B]::keybd_event(0x11,0,2,[UIntPtr]::Zero)';
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);
}

test.describe('installed app', () => {
  test.skip(!process.env.FLOATAI_APP_EXE, 'Set FLOATAI_APP_EXE to the installed FloatAI.exe');
  test.afterEach(async () => {
    await closeAll();
  });

  test('autostart writes and removes the Windows Run entry and survives a restart', async () => {
    test.skip(runEntry() !== null, 'A FloatAI autostart entry already exists; not touching it');
    const profile = tempDir('installed');
    let { app, win } = await launch(profile, [], { realLoginItems: true });
    try {
      await win.getByTestId('autostart').click();
      await expect(win.getByTestId('autostart')).toBeChecked();
      const entry = runEntry();
      expect(entry).toContain('FloatAI.exe');
      expect(entry).toContain('--hidden');
      await quit(app);
      ({ app, win } = await launch(profile, [], { realLoginItems: true }));
      await win.getByTestId('open-settings').click().catch(() => undefined);
      await expect(win.getByTestId('autostart')).toBeChecked();
      await win.getByTestId('autostart').click();
      await expect(win.getByTestId('autostart')).not.toBeChecked();
      expect(runEntry()).toBeNull();
    } finally {
      if (runEntry() !== null) execFileSync('reg', ['delete', RUN_KEY, '/v', 'FloatAI', '/f']);
      await quit(app);
    }
  });

  test('a real key press of the global shortcut shows and hides the window', async () => {
    const { app, win } = await launch(tempDir('installed-keys'));
    await win.getByTestId('hide').click();
    const visible = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isVisible()));
    await expect.poll(visible).toBe(false);
    pressToggle();
    await expect.poll(visible, { timeout: 5000 }).toBe(true);
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isFocused()))).toBe(true);
    pressToggle();
    await expect.poll(visible, { timeout: 5000 }).toBe(false);
    await quit(app);
  });
});
