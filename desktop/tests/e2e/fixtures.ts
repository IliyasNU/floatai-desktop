import { _electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const appDir = join(__dirname, '..', '..');

export function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `floatai-${prefix}-`));
}

/** Browser automation profiles do not save synthetic Moodle passwords or show native credential bubbles. */
export function chromeProfile(prefix: string): string {
  const dir = tempDir(prefix);
  mkdirSync(join(dir, 'Default'));
  writeFileSync(join(dir, 'Default', 'Preferences'), JSON.stringify({ credentials_enable_service: false, profile: { password_manager_enabled: false }, autofill: { profile_enabled: false, credit_card_enabled: false } }));
  return dir;
}

const running = new Set<ElectronApplication>();

/** Closes apps a failed test left running, so they do not hold global shortcuts for the next test. */
export async function closeAll(): Promise<void> {
  for (const app of running) {
    running.delete(app);
    if (app.process().exitCode === null) {
      app.process().kill();
      await new Promise((r) => setTimeout(r, 300));
    }
  }
}

export interface Launched {
  app: ElectronApplication;
  win: Page;
}

/** Starts the built dev app with its own profile folder. Login items are simulated so tests never touch the registry. */
export async function launch(userData: string, args: string[] = [], opts: { realLoginItems?: boolean } = {}): Promise<Launched> {
  // FLOATAI_APP_EXE runs the same tests against an installed FloatAI.exe instead of the dev build.
  const exe = process.env.FLOATAI_APP_EXE;
  const app = await _electron.launch({
    ...(exe ? { executablePath: exe } : {}),
    args: exe ? args : [appDir, ...args],
    env: { ...process.env, FLOATAI_USER_DATA: userData, FLOATAI_TEST: '1', FLOATAI_FAKE_LOGIN_ITEMS: opts.realLoginItems ? '0' : '1' },
  });
  running.add(app);
  app.process().once('exit', () => running.delete(app));
  const win = await app.firstWindow();
  await win.waitForLoadState('domcontentloaded');
  return { app, win };
}

/** Quits through the tray's code path and waits for the process to end. */
export async function quit(app: ElectronApplication): Promise<void> {
  const proc = app.process();
  if (proc.exitCode !== null) return;
  const closed = new Promise<void>((r) => proc.once('exit', () => r()));
  await app.evaluate(() => (globalThis as unknown as { __floatai: { quit(): void } }).__floatai.quit()).catch(() => undefined);
  await closed;
}

export async function configure(win: Page, baseUrl: string, key: string, model = 'mock-small'): Promise<void> {
  if (!(await win.getByTestId('settings').isVisible())) await win.getByTestId('open-settings').click();
  await win.getByTestId('provider').selectOption('custom');
  await win.getByTestId('base-url').fill(baseUrl);
  await win.getByTestId('api-key').fill(key);
  await win.getByTestId('model').fill(model);
  await win.getByTestId('save-api').click();
  await win.getByTestId('key-status').getByText('зашифрован').waitFor();
}
