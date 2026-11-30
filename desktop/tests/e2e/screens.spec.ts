/** Screenshots of the main views for a visual check. Run on demand: FLOATAI_SCREENS=<folder> npx playwright test screens */
import { test } from '@playwright/test';
import { join } from 'node:path';
import { configure, launch, quit, tempDir } from './fixtures';
import { MOCK_KEY, startMockProvider } from './mockProvider';

test('screens', async () => {
  const out = process.env.FLOATAI_SCREENS;
  test.skip(!out, 'Set FLOATAI_SCREENS to a folder');
  const mock = await startMockProvider();
  const { app, win } = await launch(tempDir('screens'));
  await win.screenshot({ path: join(out!, '1-first-run-settings.png') });
  await configure(win, mock.url, MOCK_KEY);
  await win.getByTestId('back').click();
  await win.screenshot({ path: join(out!, '2-empty-chat.png') });
  await app.evaluate(() => {
    const h = (globalThis as unknown as { __floatai: { setTarget(s: unknown): void } }).__floatai;
    h.setTarget({
      window: { hwnd: '1', pid: 1, process: 'chrome', title: 'Quiz', className: 'Chrome_WidgetWin_1', elevated: false },
      element: { runtimeId: '1', controlType: 'Edit', localizedControlType: 'поле', name: 'Ответ', automationId: '', className: '', frameworkId: 'Chrome', pid: 1, isPassword: false, isEnabled: true, isKeyboardFocusable: true, hasKeyboardFocus: true, hasValue: true, isReadOnly: false, valueLength: 0, hasText: true, selectionLength: 0, inForeground: true },
    });
  });
  await win.getByTestId('input').fill('Что такое энтропия? Ответь кратко, **с примером**.');
  await win.getByTestId('send').click();
  await win.getByTestId('answer').last().waitFor();
  await win.waitForTimeout(500);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.send('floatai:event', { type: 'attach', attachment: { kind: 'text', data: 'Question: what is two plus two? Options: 3, 4, 5.', source: 'Chrome' } }));
  await win.waitForTimeout(300);
  await win.screenshot({ path: join(out!, '3-chat.png') });
  await quit(app);
  await mock.close();
});
