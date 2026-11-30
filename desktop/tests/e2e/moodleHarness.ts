import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import type { WindowFacts } from '../../src/core/target';

type Hooks = { __floatai: { onToggle(): Promise<void>; getTarget(): { snapshot: { window: WindowFacts } }; chatWindow(): { hide(): void; getNativeWindowHandle(): Buffer }; helper: { request<T>(cmd: string, args?: object): Promise<T> } } };

export async function focusApp(app: ElectronApplication): Promise<void> {
  const hwnd = await app.evaluate(() => (globalThis as unknown as Hooks).__floatai.chatWindow().getNativeWindowHandle().readBigUInt64LE().toString());
  const r = await app.evaluate(async (_e, hwnd) => (globalThis as unknown as Hooks).__floatai.helper.request<{ active: boolean }>('activate', { hwnd }), hwnd);
  expect(r.active).toBe(true);
}

export async function captureBrowser(app: ElectronApplication, page: Page): Promise<void> {
  await app.evaluate(() => (globalThis as unknown as Hooks).__floatai.chatWindow().hide());
  await page.bringToFront();
  const title = await page.title();
  const hwnd = execFileSync('powershell.exe', ['-NoProfile', '-Command', `$p = Get-Process chrome | Where-Object { $_.MainWindowTitle -like '${title.replace(/'/g, "''")}*' }; ($p | Select-Object -First 1).MainWindowHandle.ToInt64()`], { encoding: 'utf8', windowsHide: true }).trim();
  expect(hwnd).toMatch(/^[1-9]\d*$/);
  await app.evaluate(async (_e, hwnd) => (globalThis as unknown as Hooks).__floatai.helper.request('activate', { hwnd }), hwnd);
  await expect.poll(async () => app.evaluate(async () => (globalThis as unknown as Hooks).__floatai.helper.request<{ window: WindowFacts }>('foreground').then((r) => r.window.title))).toContain(title);
  // Dismiss Chrome's native save-password bubble in this throwaway profile. It legitimately covers question images.
  await app.evaluate(async () => (globalThis as unknown as Hooks).__floatai.helper.request('testEscape'));
  await app.evaluate(async () => (globalThis as unknown as Hooks).__floatai.onToggle());
}

