import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { walk, type UiaNode } from '../../src/core/moodle';

/** Shared steps of the real-Moodle picture and formula tests (synthetic quiz from tests/moodle-media.php). */
export const url = process.env.FLOATAI_DESKTOP_MOODLE_URL ?? '';
export const project = process.env.FLOATAI_STAND_PROJECT ?? '';
export type Hooks = { __floatai: { getTarget(): { snapshot: { window: { hwnd: string } } }; chatWindow(): { hide(): void }; helper: { request<T>(cmd: string, args?: object): Promise<T> } } };

export async function attempt(page: Page, id: string): Promise<URL> {
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(url)) throw new Error('Local stand only');
  const stand = JSON.parse(readFileSync(join(__dirname, '../../../tests/moodle-stand/stand.json'), 'utf8')) as { student: string; password: string };
  await page.goto(`${url}/login/index.php`); await page.waitForLoadState('networkidle');
  await page.locator('#username').fill(stand.student); await page.locator('#password').fill(stand.password);
  await Promise.all([page.waitForURL((u) => !u.pathname.startsWith('/login/'), { timeout: 15000 }), page.locator('#loginbtn').click()]);
  await page.goto(`${url}/mod/quiz/view.php?id=${id}`);
  await page.getByRole('button', { name: /Attempt quiz|Continue your attempt|Re-attempt quiz/ }).first().click();
  if (await page.locator('#id_submitbutton').isVisible().catch(() => false)) await page.locator('#id_submitbutton').click();
  await page.waitForURL(/attempt\.php/);
  return new URL(page.url());
}
/** Recreates only the FLOATAI-DESKTOP-MEDIA course, so every run starts with unanswered questions. */
export function freshMediaQuiz(): { cmid: string; pages: Record<string, number> } {
  const compose = ['compose', '-f', join(__dirname, '../../../tests/moodle-stand/compose.yaml'), '-p', project];
  const env = { ...process.env, FLOATAI_STAND_PORT: new URL(url).port };
  execFileSync('docker', [...compose, 'cp', join(__dirname, '../moodle-media.php'), 'web:/var/www/html/floatai_media.php'], { env, stdio: 'pipe' });
  execFileSync('docker', [...compose, 'exec', '-T', 'web', 'chown', 'www-data:www-data', '/var/www/html/floatai_media.php'], { env, stdio: 'pipe' });
  const out = execFileSync('docker', [...compose, 'exec', '-T', '-u', 'www-data', 'web', 'php', '/var/www/html/floatai_media.php'], { env, encoding: 'utf8' });
  const r = JSON.parse(out.trim().split('\n').at(-1)!) as { cmid: number; pages: Record<string, number> };
  return { cmid: String(r.cmid), pages: r.pages };
}
export async function openPage(page: Page, attemptUrl: URL, n: number): Promise<void> {
  const target = new URL(attemptUrl); target.searchParams.set('page', String(n)); await page.goto(target.toString());
  // MathJax replaces TeX after load; pictures must be decoded before they are captured.
  await page.waitForFunction(() => ![...document.querySelectorAll('.que .qtext, .que .answer')].some((e) => /\\\(|\\\[/.test(e.textContent ?? '')) && [...document.images].every((i) => i.complete), null, { timeout: 30000 });
  // Wait for MathJax's own queue too (typesetting and its accessible MathML), then for Chrome's accessibility update.
  await page.evaluate(() => new Promise<void>((resolve) => {
    const mj = (window as unknown as { MathJax?: { Hub?: { Queue(...a: unknown[]): void } } }).MathJax;
    // Moodle starts MathJax's queue only on pages with formulas; elsewhere it would never run.
    if (mj?.Hub && document.querySelector('.filter_mathjaxloader_equation')) { mj.Hub.Queue([resolve]); setTimeout(resolve, 10000); } else resolve();
  }));
  await page.waitForTimeout(700);
}
export async function uiaTree(app: ElectronApplication): Promise<UiaNode> {
  return (await app.evaluate(async () => {
    const h = (globalThis as unknown as Hooks).__floatai, hwnd = h.getTarget().snapshot.window.hwnd;
    await h.helper.request('activate', { hwnd });
    return h.helper.request<{ tree: UiaNode }>('dumpTree', { hwnd, maxDepth: 40, maxNodes: 4000 });
  })).tree;
}
/** A native left click (SendInput) in the middle of the accessibility node with this exact text. */
export async function nativeClick(app: ElectronApplication, text: string): Promise<void> {
  const r = [...walk(await uiaTree(app))].find((n) => n.type === 'Text' && n.name.trim() === text)?.rect;
  if (!r) throw new Error(`No text "${text}" on the page`);
  await app.evaluate(async (_e, p) => (globalThis as unknown as Hooks).__floatai.helper.request('testClick', p), { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
}
export async function centreOf(app: ElectronApplication, pick: (n: UiaNode) => boolean): Promise<{ x: number; y: number }> {
  const r = [...walk(await uiaTree(app))].find(pick)!.rect!;
  return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
}
/** Hides the chat and makes the browser the foreground window, as after a user's click. */
export async function backToBrowser(app: ElectronApplication): Promise<void> {
  await app.evaluate(async () => { const h = (globalThis as unknown as Hooks).__floatai; h.chatWindow().hide(); await new Promise((r) => setTimeout(r, 400)); await h.helper.request('activate', { hwnd: h.getTarget().snapshot.window.hwnd }); });
}
/** Re-renders the i-th MathJax formula of the page with other TeX, as a page script replacing a formula would. */
export async function replaceFormula(page: Page, i: number, tex: string): Promise<void> {
  await page.evaluate(({ i, tex }) => new Promise<void>((resolve) => {
    const mj = (window as unknown as { MathJax: { Hub: { getAllJax(): unknown[]; Queue(...a: unknown[]): void } } }).MathJax;
    mj.Hub.Queue(['Text', mj.Hub.getAllJax()[i], tex], [resolve]);
  }), { i, tex });
}
export const clickText: Record<string, string> = {
  cond: 'What colour is the circle in the picture?', options: 'Which figure shows the green circle?', both: 'Which option has the same colour as this square?',
  number: 'Write the result shown in the picture.', many: 'Select every picture with a green circle.', long: 'Look at the first picture.', noalt: 'Which picture is red?',
  linear: 'Solve 3x + 5 = 20. What is x?', fraction: 'Evaluate', root: 'Let', nested: 'What is the value of', matrix: 'Compute the determinant of', sum: 'Compute',
  formulaimage: 'Solve the equation in the picture.', similar: 'Which expression equals 2 when x = 3?', mixed: 'The picture shows a square with side', mathml: 'Evaluate',
};
export type Expected = { radio: number } | { checks: number[] } | { text: string };
/** The correct answers of the synthetic quiz. */
export const expected: Record<string, Expected> = {
  cond: { radio: 1 }, options: { radio: 2 }, both: { radio: 1 }, number: { text: '4' }, many: { checks: [0, 2] }, long: { radio: 1 }, noalt: { radio: 0 },
  linear: { text: '5' }, fraction: { text: '2' }, root: { text: '5' }, nested: { radio: 0 }, matrix: { text: '5' }, sum: { text: '12' },
  formulaimage: { text: '7' }, similar: { radio: 0 }, mixed: { text: '9' }, mathml: { text: '2' },
};
export async function answerState(page: Page): Promise<{ radios: boolean[]; checks: boolean[]; texts: string[] }> {
  const radios = await page.locator('.que .answer input[type=radio]').evaluateAll((xs) => xs.map((x) => (x as HTMLInputElement).checked));
  const checks = await page.locator('.que .answer input[type=checkbox]').evaluateAll((xs) => xs.map((x) => (x as HTMLInputElement).checked));
  const texts = await page.locator('.que input[type=text]').evaluateAll((xs) => xs.map((x) => (x as HTMLInputElement).value));
  return { radios, checks, texts };
}
export function matches(state: Awaited<ReturnType<typeof answerState>>, e: Expected): boolean {
  if ('radio' in e) return JSON.stringify(state.radios) === JSON.stringify(state.radios.map((_v, i) => i === e.radio));
  if ('checks' in e) return JSON.stringify(state.checks) === JSON.stringify(state.checks.map((_v, i) => e.checks.includes(i)));
  return JSON.stringify(state.texts) === JSON.stringify([e.text]);
}
export async function expectAnswer(page: Page, key: string): Promise<void> {
  const state = await answerState(page);
  expect(matches(state, expected[key]!), `${key}: ${JSON.stringify(state)}`).toBe(true);
}
export async function expectUnanswered(page: Page, key: string): Promise<void> {
  const s = await answerState(page);
  expect(s.radios.some(Boolean) || s.checks.some(Boolean) || s.texts.some((t) => t !== ''), `${key}: ${JSON.stringify(s)}`).toBe(false);
}
/** Moodle's own Next button saves the page; the test (not FloatAI) presses it, then reads the page fresh from the server. */
export async function nextAndBack(page: Page, attemptUrl: URL, n: number): Promise<void> {
  await page.locator('#mod_quiz-next-nav').click();
  await page.waitForURL((u) => u.searchParams.get('page') === String(n + 1) || u.pathname.endsWith('/summary.php'));
  await openPage(page, attemptUrl, n);
}
