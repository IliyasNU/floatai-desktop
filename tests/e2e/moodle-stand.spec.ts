import { chromium, expect, test, type BrowserContext, type Page, type Worker } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMockProvider, type MockProvider } from './mockProvider';

/**
 * FloatAI against a real Moodle 4.5 with its own question JavaScript, on self-made questions.
 * Start the stand first: `node tests/moodle-stand/stand.mjs up --moodle <Moodle source>`. Without it these tests skip.
 */
const DIST = path.resolve('dist-test');
/**
 * FLOATAI_STAND_URL points the test at a separate stand (see stand.mjs). FLOATAI_REQUIRE_MOODLE=1, set by the release
 * check, turns a missing stand into a failure instead of a skip.
 */
const stand = JSON.parse(fs.readFileSync(path.resolve('tests/moodle-stand/stand.json'), 'utf8')) as {
  url: string; student: string; password: string;
};
if (process.env.FLOATAI_STAND_URL) stand.url = process.env.FLOATAI_STAND_URL;

let context: BrowserContext;
let sw: Worker;
let provider: MockProvider;
let page: Page;
let extensionId = '';
let quizId = 0;

async function standUp(): Promise<boolean> {
  try {
    return (await fetch(`${stand.url}/login/index.php`, { signal: AbortSignal.timeout(5000) })).ok;
  } catch {
    return false;
  }
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  // stand.mjs info and reset below act on the Docker project of FLOATAI_STAND_PROJECT and FLOATAI_STAND_PORT. A URL that
  // points elsewhere would test one stand and reset another, so the two must agree.
  if (new URL(stand.url).port !== (process.env.FLOATAI_STAND_PORT || '8765')) {
    throw new Error('FLOATAI_STAND_URL and FLOATAI_STAND_PORT name different stands');
  }
  const available = await standUp();
  if (!available && process.env.FLOATAI_REQUIRE_MOODLE === '1') throw new Error(`The Moodle stand at ${stand.url} is required but not running`);
  test.skip(!available, 'The local Moodle stand is not running');
  // Creates the quiz if this version of the setup script has not yet, then starts a fresh attempt every run.
  const script = path.resolve('tests/moodle-stand/stand.mjs');
  const info = execFileSync('node', [script, 'info'], { encoding: 'utf8' }).trim().split('\n').at(-1) ?? '';
  quizId = (JSON.parse(info) as { cmid: number }).cmid;
  execFileSync('node', [script, 'reset'], { stdio: 'pipe' });
  provider = await startMockProvider();
  context = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'floatai-moodle-')), {
    channel: 'chromium',
    executablePath: process.env.FLOATAI_CHROMIUM,
    headless: true,
    ignoreHTTPSErrors: true,
    args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, '--ignore-certificate-errors'],
  });
  sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  extensionId = new URL(sw.url()).host;
  await sw.evaluate(async ({ endpoint }) => {
    const u = new URL(endpoint);
    await chrome.storage.local.set({
      api: {
        baseUrl: endpoint.replace(/\/chat\/completions$/, ''), origin: u.origin, host: u.host, endpoint,
        permissionPattern: 'https://localhost/*', model: 'mock-model', apiKey: 'sk-stand-test-key-0042', verified: null,
      },
    });
  }, { endpoint: provider.endpoint });

  page = await context.newPage();
  await page.goto(`${stand.url}/login/index.php`);
  // Moodle 4.5 replaces the password box with a show/hide control after load, which would drop text typed earlier.
  await page.waitForLoadState('networkidle');
  await page.fill('#username', stand.student);
  await page.fill('#password', stand.password);
  await expect(page.locator('#password')).toHaveValue(stand.password);
  await Promise.all([page.waitForURL((url) => !url.pathname.startsWith('/login/')), page.click('#loginbtn')]);
  await page.goto(`${stand.url}/mod/quiz/view.php?id=${quizId}`);
  await page.locator('button:has-text("Attempt quiz"), button:has-text("Continue your attempt"), button:has-text("Re-attempt quiz")').first().click();
  const confirm = page.locator('#id_submitbutton');
  if (await confirm.isVisible().catch(() => false)) await confirm.click();
  await widgetReady();
});

test.afterAll(async () => {
  await context?.close();
  await provider?.close();
});

async function widgetReady(): Promise<void> {
  await page.waitForSelector('.que.ddwtos .draghome.dragplaceholder', { state: 'attached' });
  await page.waitForSelector('.que.ddwtos .draghome.unplaced, .que.ddwtos .draghome.placed', { state: 'attached' });
}

async function saveSettings(settings: Record<string, unknown>): Promise<void> {
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  const result = await options.evaluate(async (patch) => chrome.runtime.sendMessage({ type: 'OPT_SAVE_SETTINGS', settings: patch }), settings);
  expect(result.ok).toBe(true);
  await options.close();
  await page.bringToFront();
}

async function pressShortcut(): Promise<void> {
  await page.bringToFront();
  await sw.evaluate(async (pageUrl) => {
    const tab = (await chrome.tabs.query({ active: true })).find((candidate) => candidate.url === pageUrl);
    if (!tab) throw new Error('Active quiz tab not found');
    (self as unknown as { __floataiTest: { onCommand(name: string, tab?: chrome.tabs.Tab): void } }).__floataiTest.onCommand('highlight-answer', tab);
  }, page.url());
}

function actionTitle(): Promise<string> {
  return sw.evaluate(async (pageUrl) => {
    const tab = (await chrome.tabs.query({ active: true })).find((candidate) => candidate.url === pageUrl);
    return chrome.action.getTitle({ tabId: tab?.id });
  }, page.url());
}

async function openChat(): Promise<void> {
  await sw.evaluate(async (pageUrl) => {
    const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === pageUrl);
    if (tab?.id === undefined) throw new Error('tab not found');
    await (self as unknown as { __floataiTest: { injectInto(id: number): Promise<void> } }).__floataiTest.injectInto(tab.id);
  }, page.url());
  await expect(page.locator('.fa-window')).toBeVisible();
}

/** Selects a few words of the question text (or of another part of the question), as a user does in selection mode. */
async function selectWords(question: string, words: string, part = '.qtext'): Promise<void> {
  await page.evaluate(({ question, words, part }) => {
    const qtext = document.querySelector(`${question} ${part}`)!;
    const walker = document.createTreeWalker(qtext, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      const start = node.data.indexOf(words);
      if (start < 0) continue;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + words.length);
      document.getSelection()!.removeAllRanges();
      document.getSelection()!.addRange(range);
      return;
    }
    throw new Error(`Text not found: ${words}`);
  }, { question, words, part });
}

const placeValues = (question: string): Promise<string[]> =>
  page.locator(`${question} input.placeinput`).evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value));

const placedChoices = (question: string): Promise<Array<string | null>> => page.evaluate((question) => {
  const root = document.querySelector(question)!;
  return Array.from(root.querySelectorAll('input.placeinput')).map((_, index) => {
    const drag = root.querySelector(`span.draghome.inplace${index + 1}`);
    return drag ? /choice(\d+)/.exec(drag.className)?.[1] ?? null : null;
  });
}, question);

function lastUserContent(): string {
  const content = provider.requests.at(-1)?.body.messages?.find(({ role }) => role === 'user')?.content;
  return typeof content === 'string' ? content : JSON.stringify(content);
}

// Moodle names each question "question-<usage>-<slot>". The stand quiz has 28 slots on seven pages: these nine on pages
// 1 to 4, then the simple types for selection mode on page 5, the same types for click mode on page 6, and a description.
const REFERENCE = '.que.ddwtos[id$="-1"]';
const GROUPS = '.que.ddwtos[id$="-2"]';
const SINGLE = '.que.multichoice[id$="-3"]';
const MULTIPLE = '.que.multichoice[id$="-4"]';
const SHORT = '.que.shortanswer[id$="-5"]';
const INCIDENTS = '.que.match[id$="-6"]';
const CAPITALS = '.que.match[id$="-7"]';
const RANDOM_MATCH = '.que.randomsamatch[id$="-9"]';

/** The quiz page shown, 1-based. Moodle puts `page=N` (0-based) into the URL from the second page on. */
const currentPage = (): number => Number(new URL(page.url()).searchParams.get('page') ?? '0') + 1;

/**
 * Moves with Moodle's own "Next page" and "Previous page" buttons, as a student does. Each move submits the attempt form,
 * so Moodle saves the answers of the page it leaves. FloatAI itself never navigates. The tests never move forward from
 * the last page, where "Next page" becomes "Finish attempt".
 */
async function goToPage(number: number): Promise<void> {
  while (currentPage() !== number) {
    const name = currentPage() < number ? 'next' : 'previous';
    await Promise.all([page.waitForURL((url) => url.pathname.endsWith('/attempt.php')), page.locator(`#responseform input[name="${name}"]`).click()]);
    await page.waitForLoadState('load');
  }
}

test('a reference question in two rows is filled through the Moodle widget and Moodle keeps it after leaving the page', async () => {
  await saveSettings({ courseContext: 'Reference style: Author, A. (Year). Title. Journal, volume(issue), pages. DOI' });
  provider.answer = '{"matches":{"S1":"I1","S2":"I2","S3":"I3","S4":"I4","S5":"I5","S6":"I6"}}';
  const before = provider.requests.length;
  await selectWords(REFERENCE, 'correct reference');
  await pressShortcut();
  await expect.poll(actionTitle, { timeout: 15_000 }).toContain('Элементы расставлены на странице');
  expect(provider.requests).toHaveLength(before + 1);

  const user = lastUserContent();
  expect(user).toContain('Build a correct reference by dragging and dropping the given elements.\n[S1] ([S2] ). [S3] .\n[S4] , [S5] . [S6]');
  expect(user).toContain('"id":"I6","group":1,"text":"https://doi.org/10.5555/stand.2021.014","reusable":false');
  expect(user).toContain('{"matches":{"S1":"I3","S2":"I1"}}');
  expect(user).toContain('Reference style: Author, A.');
  expect(user).not.toMatch(/sesskey|Flag question|Marked out of|Blank 1 Question|attempt=/);
  expect(provider.requests.at(-1)?.body.messages?.[0]?.content).toContain('общие знания');

  expect(await placeValues(REFERENCE)).toEqual(['1', '2', '3', '4', '5', '6']);
  expect(await placedChoices(REFERENCE)).toEqual(['1', '2', '3', '4', '5', '6']);
  expect(page.url()).toContain('attempt.php');
  await expect(page.locator('.fa-window, .fa-mini')).toHaveCount(0);

  // Leave the page and come back: Moodle renders the saved answer on the server.
  await goToPage(2);
  await widgetReady();
  await goToPage(1);
  await widgetReady();
  expect(await placeValues(REFERENCE)).toEqual(['1', '2', '3', '4', '5', '6']);
  expect(await placedChoices(REFERENCE)).toEqual(['1', '2', '3', '4', '5', '6']);
});

test('a reply that arrives after the user moved an item is not applied', async () => {
  await goToPage(2);
  await widgetReady();
  provider.answer = '{"matches":{"S1":"I1","S2":"I2","S3":"I5","S4":"I3","S5":"I6"}}';
  provider.delayMs = 2000;
  try {
    await selectWords(GROUPS, 'Complete the sentence');
    await pressShortcut();
    await expect.poll(() => provider.requests.at(-1)?.body.messages?.length ?? 0).toBeGreaterThan(0);
    // The user puts an item into the first place with the keyboard, as Moodle allows.
    await page.locator(`${GROUPS} span.drop.place1`).focus();
    await page.keyboard.press('Space');
    await expect.poll(() => placeValues(GROUPS)).toEqual(['1', '0', '0', '0', '0']);
    await expect.poll(actionTitle, { timeout: 15_000 }).toContain('Ответ изменён вручную');
    await page.waitForTimeout(500);
    expect(await placeValues(GROUPS)).toEqual(['1', '0', '0', '0', '0']);
    // The user takes the item back out.
    await page.locator(`${GROUPS} span.draghome.inplace1`).focus();
    await page.keyboard.press('Escape');
    await expect.poll(() => placeValues(GROUPS)).toEqual(['0', '0', '0', '0', '0']);
  } finally {
    provider.delayMs = 0;
  }
});

test('in click mode places and items keep their own action, and a click on the question text asks once', async () => {
  await saveSettings({ answerTrigger: 'click' });
  try {
    // Saving settings sends the new mode to the open quiz.
    await page.waitForTimeout(300);
    const before = provider.requests.length;
    await page.locator(`${GROUPS} span.drop.place1`).click();
    await page.locator(`${GROUPS} .answercontainer span.draghome.unplaced`).first().click();
    await page.waitForTimeout(1200);
    expect(provider.requests).toHaveLength(before);
    expect(await placeValues(GROUPS)).toEqual(['0', '0', '0', '0', '0']);

    provider.answer = '{"matches":null,"reason":"No course rules for this sentence"}';
    await page.locator(`${GROUPS} .qtext p`).click({ position: { x: 8, y: 6 } });
    await expect.poll(actionTitle, { timeout: 15_000 }).toContain('Модели не хватило данных');
    expect(provider.requests).toHaveLength(before + 1);
    expect(await placeValues(GROUPS)).toEqual(['0', '0', '0', '0', '0']);
  } finally {
    await saveSettings({ answerTrigger: 'selection' });
  }
});

test('an invalid match changes nothing, the chat explains it, and an explicit retry fills the question', async () => {
  // I1 is "Red" of group 1; S3 takes only group 2.
  provider.answer = '{"matches":{"S1":"I1","S2":"I2","S3":"I1","S4":"I3","S5":"I6"}}';
  const before = provider.requests.length;
  await selectWords(GROUPS, 'Complete the sentence');
  await pressShortcut();
  await expect.poll(actionTitle, { timeout: 15_000 }).toContain('Модель указала несуществующий вариант');
  expect(provider.requests).toHaveLength(before + 1);
  expect(await placeValues(GROUPS)).toEqual(['0', '0', '0', '0', '0']);
  const user = lastUserContent();
  expect(user).toContain('Complete the sentence: [S1] and [S2] are [S3] , and [S4] is a [S5] .');
  expect(user).toContain('{"id":"I1","group":1,"text":"Red","reusable":false}');
  expect(user).toContain('{"id":"I4","group":1,"text":"Red","reusable":false}');
  expect(user).toContain('{"id":"I6","group":2,"text":"shape","reusable":true}');

  await openChat();
  const answer = page.locator('.fa-answer').last();
  await expect(answer).toContainText('Модель указала вариант, которого нет в вопросе (элемент I1 не подходит к месту S3)');
  await answer.locator('summary', { hasText: 'Исходный ответ модели' }).click();
  await expect(answer.locator('.fa-raw__text')).toHaveText(provider.answer);
  // Nothing is asked again by itself.
  await page.waitForTimeout(1000);
  expect(provider.requests).toHaveLength(before + 1);

  provider.answer = '{"matches":{"S1":"I4","S2":"I2","S3":"I5","S4":"I3","S5":"I6"}}';
  await answer.getByRole('button', { name: 'Повторить запрос' }).click();
  await expect.poll(actionTitle, { timeout: 15_000 }).toContain('Элементы расставлены на странице');
  expect(provider.requests).toHaveLength(before + 2);
  expect(await placeValues(GROUPS)).toEqual(['4', '2', '1', '3', '2']);
  expect(await placedChoices(GROUPS)).toEqual(['4', '2', '1', '3', '2']);

  await goToPage(3);
  await goToPage(2);
  await widgetReady();
  expect(await placeValues(GROUPS)).toEqual(['4', '2', '1', '3', '2']);
  expect(await placedChoices(GROUPS)).toEqual(['4', '2', '1', '3', '2']);
});

test('single choice, multiple choice and a text box still work on real Moodle markup', async () => {
  await goToPage(3);
  const single = page.locator(SINGLE);
  const multiple = page.locator(MULTIPLE);
  const short = page.locator(SHORT);

  // A reply without an answer checks nothing and says why.
  provider.answer = '{"answer":null,"reason":"no data"}';
  await selectWords(SINGLE, 'Red Planet');
  await pressShortcut();
  await expect.poll(actionTitle, { timeout: 15_000 }).toContain('Модели не хватило данных');
  await expect(single.locator('input[type="radio"]:checked:not([value="-1"])')).toHaveCount(0);

  provider.answer = '{"answer":1}';
  await selectWords(SINGLE, 'Red Planet');
  await pressShortcut();
  await expect(single.locator('input[type="radio"]').first()).toBeChecked();

  provider.answer = '{"answers":[1,3]}';
  await selectWords(MULTIPLE, 'numbers are prime');
  await pressShortcut();
  await expect(multiple.locator('input[type="checkbox"]').nth(0)).toBeChecked();
  await expect(multiple.locator('input[type="checkbox"]').nth(2)).toBeChecked();
  await expect(multiple.locator('input[type="checkbox"]').nth(1)).not.toBeChecked();

  provider.answer = '{"answer":"Paris"}';
  await selectWords(SHORT, 'capital of France');
  await pressShortcut();
  await expect(short.locator('input[type="text"]')).toHaveValue('Paris');

  await goToPage(1);
  await goToPage(3);
  await expect(single.locator('input[type="radio"]').first()).toBeChecked();
  await expect(multiple.locator('input[type="checkbox"]').nth(2)).toBeChecked();
  await expect(short.locator('input[type="text"]')).toHaveValue('Paris');
});

// ——— Matching questions with a drop-down list in each row ———

const INCIDENT_CATEGORIES: Record<string, string> = {
  'A forklift tips over in the warehouse.': 'Safety',
  'A phishing email collects staff passwords.': 'Security',
  'A wet floor makes a visitor slip in the lobby.': 'Safety',
  'Someone copies exam files from an unlocked laptop.': 'Security',
  'An overheated battery starts a small fire in the lab.': 'Safety',
};
const CAPITAL_OF: Record<string, string> = { France: 'Paris', Italy: 'Rome', Japan: 'Tokyo' };

type ShownRow = { text: string; options: string[]; chosen: string };

/** The rows of a matching question as the student sees them: row text, the labels of its list, and the chosen label. */
const shownRows = (question: string): Promise<ShownRow[]> => page.locator(`${question} table.answer tr`).evaluateAll((rows) => rows.map((row) => {
  const select = row.querySelector('select')!;
  return {
    text: (row.querySelector('td.text')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
    options: Array.from(select.options).slice(1).map((option) => option.text.trim()),
    chosen: select.selectedIndex > 0 ? select.options[select.selectedIndex]!.text.trim() : '',
  };
}));

/**
 * The reply a correct model gives: FloatAI numbers rows R1… in page order and options O1… in the order they first
 * appear in the lists. Moodle shuffles both for each attempt, so the test reads them from the page.
 */
function selectionsFor(rows: ShownRow[], answer: (text: string) => string, skip: string[] = []): string {
  const ids = new Map<string, string>();
  for (const { options } of rows) for (const label of options) if (!ids.has(label)) ids.set(label, `O${ids.size + 1}`);
  const selections = rows.flatMap(({ text }, index) => (skip.includes(text) ? [] : [{ rowId: `R${index + 1}`, optionId: ids.get(answer(text))! }]));
  return JSON.stringify({ selections });
}

const chosenLabels = async (question: string): Promise<string[]> => (await shownRows(question)).map(({ chosen }) => chosen);

test('a matching question is filled from a few words of its condition, and Moodle keeps the choices after leaving the page', async () => {
  await goToPage(4);
  const rows = await shownRows(INCIDENTS);
  expect(rows.map(({ text }) => text).sort()).toEqual(Object.keys(INCIDENT_CATEGORIES).sort());
  for (const { options } of rows) expect([...options].sort()).toEqual(['Safety', 'Security']);
  // The student has already answered one row. FloatAI keeps it, even though it is wrong.
  const own = 'A wet floor makes a visitor slip in the lobby.';
  const ownIndex = rows.findIndex(({ text }) => text === own);
  await page.locator(`${INCIDENTS} select`).nth(ownIndex).selectOption({ label: 'Security' });
  const capitalsBefore = await chosenLabels(CAPITALS);

  provider.answer = selectionsFor(rows, (text) => INCIDENT_CATEGORIES[text]!, [own]);
  const before = provider.requests.length;
  await selectWords(INCIDENTS, 'safety issue');
  await pressShortcut();
  await expect.poll(actionTitle, { timeout: 15_000 }).toContain('Списки заполнены на странице');
  expect(provider.requests).toHaveLength(before + 1);

  const user = lastUserContent();
  expect(user).toContain('Decide whether each incident is a safety issue or a security issue.');
  expect(user).toContain('Строки и варианты (JSON):');
  expect(user).toContain('"text":"A forklift tips over in the warehouse."');
  expect(user).toMatch(new RegExp(`\\{"id":"R${ownIndex + 1}","text":"${own}","options":\\["O\\d","O\\d"\\],"filled":"O\\d"\\}`));
  expect(user).toContain('{"selections":[{"rowId":"R1","optionId":"O2"}');
  expect(user).not.toMatch(/sesskey|Flag question|Marked out of|Not yet answered|Answer 1|Choose\.\.\.|Match each country|Paris|At sea level|Finish attempt|Quiz navigation/);

  const expected = rows.map(({ text }) => (text === own ? 'Security' : INCIDENT_CATEGORIES[text]!));
  expect(await chosenLabels(INCIDENTS)).toEqual(expected);
  expect(await chosenLabels(CAPITALS)).toEqual(capitalsBefore);
  expect(page.url()).toContain('attempt.php');
  expect(currentPage()).toBe(4);
  await expect(page.locator('.fa-window, .fa-mini')).toHaveCount(0);

  // The chat shows each row with the chosen category, not the internal IDs.
  await openChat();
  const answer = page.locator('.fa-answer').last();
  await expect(answer).toContainText('Строка → выбранный вариант.');
  await expect(answer).toContainText('A forklift tips over in the warehouse. → Safety');
  await expect(answer).toContainText('A phishing email collects staff passwords. → Security');
  await expect(answer.locator('.fa-plain')).not.toContainText(own);
  await expect(answer.locator('.fa-plain')).not.toContainText(/\b[RO]\d\b/);

  // Moodle renders the saved choices on the server after the student leaves the page and comes back.
  await goToPage(3);
  await goToPage(4);
  expect(await chosenLabels(INCIDENTS)).toEqual(expected);
});

test('in click mode a row text asks once, lists keep their clicks, a change while waiting wins, and a bad reply changes nothing', async () => {
  await saveSettings({ answerTrigger: 'click' });
  try {
    await goToPage(4);
    // The page came from "Next page" in selection mode, so FloatAI is not on it yet. The shortcut without a selection loads it.
    await page.evaluate(() => document.getSelection()?.removeAllRanges());
    await pressShortcut();
    await expect.poll(actionTitle, { timeout: 15_000 }).toContain('Режим «По клику»: нажмите на текст вопроса');
    const incidents = await chosenLabels(INCIDENTS);
    const rows = await shownRows(CAPITALS);
    const lists = page.locator(`${CAPITALS} select`);
    const before = provider.requests.length;

    // Opening a list and clicking next to it send nothing.
    await lists.first().click();
    await page.keyboard.press('Escape');
    await page.locator(`${CAPITALS} td.control`).first().click({ position: { x: 2, y: 2 } });
    await page.waitForTimeout(1200);
    expect(provider.requests).toHaveLength(before);
    expect(await chosenLabels(CAPITALS)).toEqual(['', '', '']);

    // The student picks an option while the model works and takes it back: the reply is not applied.
    provider.answer = selectionsFor(rows, (text) => CAPITAL_OF[text]!);
    provider.delayMs = 2500;
    try {
      await page.locator(`${CAPITALS} td.text`).first().click({ position: { x: 4, y: 6 } });
      await expect.poll(() => provider.requests.length, { timeout: 5000 }).toBe(before + 1);
      await lists.nth(1).selectOption({ label: 'Rome' });
      await lists.nth(1).selectOption({ index: 0 });
      await expect.poll(actionTitle, { timeout: 15_000 }).toContain('Ответ изменён вручную');
    } finally {
      provider.delayMs = 0;
    }
    expect(await chosenLabels(CAPITALS)).toEqual(['', '', '']);

    // A reply that names an option the row does not have changes nothing, and the chat says why.
    provider.answer = JSON.stringify({ selections: [{ rowId: 'R1', optionId: 'O9' }, { rowId: 'R2', optionId: 'O1' }, { rowId: 'R3', optionId: 'O1' }] });
    await page.locator(`${CAPITALS} .qtext p`).click({ position: { x: 4, y: 6 } });
    await expect.poll(actionTitle, { timeout: 15_000 }).toContain('Модель указала несуществующий вариант');
    expect(provider.requests).toHaveLength(before + 2);
    expect(await chosenLabels(CAPITALS)).toEqual(['', '', '']);
    await openChat();
    const answer = page.locator('.fa-answer').last();
    await expect(answer).toContainText('варианта O9 нет в списке строки R1');
    await answer.locator('summary', { hasText: 'Исходный ответ модели' }).click();
    await expect(answer.locator('.fa-raw__text')).toHaveText(provider.answer);
    await page.waitForTimeout(800);
    expect(provider.requests).toHaveLength(before + 2);

    // An explicit retry fills the question.
    provider.answer = selectionsFor(rows, (text) => CAPITAL_OF[text]!);
    await answer.getByRole('button', { name: 'Повторить запрос' }).click();
    await expect.poll(actionTitle, { timeout: 15_000 }).toContain('Списки заполнены на странице');
    expect(provider.requests).toHaveLength(before + 3);
    const capitals = rows.map(({ text }) => CAPITAL_OF[text]!);
    expect(await chosenLabels(CAPITALS)).toEqual(capitals);
    expect(await chosenLabels(INCIDENTS)).toEqual(incidents);

    await goToPage(3);
    await goToPage(4);
    expect(await chosenLabels(CAPITALS)).toEqual(capitals);
    expect(await chosenLabels(INCIDENTS)).toEqual(incidents);
  } finally {
    await saveSettings({ answerTrigger: 'selection' });
  }
});

const SHORT_ANSWERS: Record<string, string> = {
  'What is the capital of France? Write one word.': 'Paris',
  'Which planet is the largest in the solar system?': 'Jupiter',
  'What is the chemical symbol for gold?': 'Au',
};

test('random short-answer matching renders like matching, a few words of one row are enough, and Moodle keeps the choices', async () => {
  await goToPage(4);
  const rows = await shownRows(RANDOM_MATCH);
  expect(rows.map(({ text }) => text).sort()).toEqual(Object.keys(SHORT_ANSWERS).sort());
  for (const { options } of rows) expect([...options].sort()).toEqual(['Au', 'Jupiter', 'Paris']);
  const others = { incidents: await chosenLabels(INCIDENTS), capitals: await chosenLabels(CAPITALS) };

  provider.answer = selectionsFor(rows, (text) => SHORT_ANSWERS[text]!);
  const before = provider.requests.length;
  await selectWords(RANDOM_MATCH, 'chemical symbol', 'table.answer');
  await pressShortcut();
  await expect.poll(actionTitle, { timeout: 15_000 }).toContain('Списки заполнены на странице');
  expect(provider.requests).toHaveLength(before + 1);
  const user = lastUserContent();
  expect(user).toContain('Match each question with its short answer.');
  expect(user).toContain('"text":"What is the chemical symbol for gold?"');
  expect(user).not.toMatch(/Decide whether|Match each country|At sea level/);

  const expected = rows.map(({ text }) => SHORT_ANSWERS[text]!);
  expect(await chosenLabels(RANDOM_MATCH)).toEqual(expected);
  expect(await chosenLabels(INCIDENTS)).toEqual(others.incidents);
  expect(await chosenLabels(CAPITALS)).toEqual(others.capitals);

  await goToPage(3);
  await goToPage(4);
  expect(await chosenLabels(RANDOM_MATCH)).toEqual(expected);
});

// ——— Simple types: page 5 in selection mode, page 6 in click mode, page 7 a description ———

const TRUE_FALSE_A = '.que.truefalse[id$="-10"]';
const MARBLES = '.que.calculatedmulti[id$="-11"]';
const MULTIPLES = '.que.calculatedmulti[id$="-12"]';
const AREA = '.que.calculated[id$="-13"]';
const TANK = '.que.calculatedsimple[id$="-14"]';
const PENCIL = '.que.numerical[id$="-15"]';
const TRACK = '.que.numerical[id$="-16"]';
const TICKETS = '.que.numerical[id$="-17"]';
const MAMMAL = '.que.multichoice[id$="-18"]';
const TRUE_FALSE_B = '.que.truefalse[id$="-19"]';
const SEATS = '.que.calculatedmulti[id$="-20"]';
const GREATER = '.que.calculatedmulti[id$="-21"]';
const RIDE = '.que.calculated[id$="-22"]';
const PRODUCT = '.que.calculatedsimple[id$="-23"]';
const NOTEBOOK = '.que.numerical[id$="-24"]';
const BOOK = '.que.numerical[id$="-25"]';
const CAR = '.que.numerical[id$="-26"]';
const EVEN = '.que.multichoice[id$="-27"]';
const END = '.que.description[id$="-28"]';

/** Sets the toolbar icon title back, so the title of an earlier action cannot pass for the result of the next one. */
function resetTitle(): Promise<void> {
  return sw.evaluate(async (pageUrl) => {
    const tab = (await chrome.tabs.query({ active: true })).find((candidate) => candidate.url === pageUrl);
    await chrome.action.setTitle({ tabId: tab?.id, title: 'FloatAI' });
  }, page.url());
}

/** Starts one answer, as the user does, and waits for the result in the toolbar icon title. */
async function answer(start: () => Promise<void>, reply: string, title: string, requests = 1): Promise<void> {
  provider.answer = reply;
  await resetTitle();
  const before = provider.requests.length;
  await start();
  await expect.poll(actionTitle, { timeout: 15_000 }).toContain(title);
  expect(provider.requests).toHaveLength(before + requests);
}

const bySelection = (question: string, words: string) => async (): Promise<void> => {
  await selectWords(question, words);
  await pressShortcut();
};
/** A plain click near the start of the question text. Some Moodle question texts have no paragraph of their own. */
const byClick = (question: string) => (): Promise<void> => page.locator(`${question} .qtext`).click({ position: { x: 4, y: 6 } });

/** The numbers Moodle put into the question text of this attempt. */
const numbersIn = async (question: string): Promise<number[]> =>
  ((await page.locator(`${question} .qtext`).innerText()).match(/\d+(?:\.\d+)?/g) ?? []).map(Number);

const CHOICES = '.answer :is(input[type="radio"], input[type="checkbox"])';

/** The text of each option without its printed letter, in page order. */
const choiceLabels = (question: string): Promise<string[]> => page.locator(`${question} ${CHOICES}`).evaluateAll((inputs) => inputs.map((input) => {
  const labelled = input.getAttribute('aria-labelledby');
  const label = labelled ? document.getElementById(labelled)?.querySelector('.flex-fill') : document.querySelector(`label[for="${CSS.escape(input.id)}"]`);
  return (label?.textContent ?? '').trim();
}));
const checked = (question: string): Promise<boolean[]> =>
  page.locator(`${question} ${CHOICES}`).evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).checked));
/** The 1-based positions of the options whose text passes `test`. */
const positions = (labels: string[], test: (label: string) => boolean): number[] => labels.flatMap((label, index) => (test(label) ? [index + 1] : []));
const only = (count: number, chosen: number[]): boolean[] => Array.from({ length: count }, (_, index) => chosen.includes(index + 1));

const numberBox = (question: string) => page.locator(`${question} input[type="text"]`);
/** The unit chosen in a unit list or with a unit radio, or "" for none. */
const chosenUnit = (question: string): Promise<string> => page.evaluate((question) => {
  const root = document.querySelector(question)!;
  const radio = root.querySelector<HTMLInputElement>('.unitchoices input:checked');
  return radio ? radio.value : root.querySelector('select')?.value ?? '';
}, question);

test('true/false, calculated multichoice, checkboxes with one right answer and a calculated number are filled from a selection, and Moodle keeps them', async () => {
  await goToPage(5);

  await answer(bySelection(TRUE_FALSE_A, 'freezes at 0 degrees'), '{"answer":1}', 'Вариант отмечен на странице');
  expect(lastUserContent()).toContain('Water freezes at 0 degrees Celsius at sea level.\n\nВарианты ответа:\nВариант 1: True\nВариант 2: False');
  expect(await checked(TRUE_FALSE_A)).toEqual([true, false]);

  // Calculated multichoice: the text and the choices hold the values of this attempt, never the formulas.
  const [red, green] = await numbersIn(MARBLES);
  const marbles = await choiceLabels(MARBLES);
  const sum = positions(marbles, (label) => Number(label) === red! + green!);
  expect(sum).toHaveLength(1);
  await answer(bySelection(MARBLES, 'How many marbles'), JSON.stringify({ answer: sum[0] }), 'Вариант отмечен на странице');
  let user = lastUserContent();
  expect(user).toContain(`A bag holds ${red} red marbles and ${green} green marbles.`);
  for (const [index, label] of marbles.entries()) expect(user).toContain(`Вариант ${index + 1}: ${String.fromCharCode(97 + index)}. ${label}`);
  expect(user).not.toMatch(/\{[a-z]\}|\{=/);
  expect(await checked(MARBLES)).toEqual(only(3, sum));

  const [k] = await numbersIn(MULTIPLES);
  const multiples = positions(await choiceLabels(MULTIPLES), (label) => Number(label) % k! === 0);
  expect(multiples).toHaveLength(2);
  await answer(bySelection(MULTIPLES, 'multiples of'), JSON.stringify({ answers: multiples }), 'Вариант отмечен на странице');
  expect(lastUserContent()).toContain(`Which of these numbers are multiples of ${k}? Select all that apply.`);
  expect(await checked(MULTIPLES)).toEqual(only(4, multiples));

  // Checkboxes with one right answer: the model picks one, and FloatAI checks only that one.
  await answer(bySelection(MAMMAL, 'is a mammal'), '{"answers":[2]}', 'Вариант отмечен на странице');
  expect(await checked(MAMMAL)).toEqual([false, true, false, false]);

  // A calculated number without units goes into the box.
  const [width, height] = await numbersIn(AREA);
  await answer(bySelection(AREA, 'What is its area'), JSON.stringify({ answer: String(width! * height!) }), 'Ответ вставлен в поле');
  user = lastUserContent();
  expect(user).toContain(`A rectangle is ${width} cm long and ${height} cm wide.`);
  expect(user).not.toMatch(/\{w\}|\{h\}|Answer:|Flag question|Marked out of|sequencecheck/);
  await expect(numberBox(AREA)).toHaveValue(String(width! * height!));
  await expect(page.locator('.fa-window, .fa-mini')).toHaveCount(0);

  await goToPage(6);
  await goToPage(5);
  expect(await checked(TRUE_FALSE_A)).toEqual([true, false]);
  expect(await checked(MARBLES)).toEqual(only(3, sum));
  expect(await checked(MULTIPLES)).toEqual(only(4, multiples));
  expect(await checked(MAMMAL)).toEqual([false, true, false, false]);
  await expect(numberBox(AREA)).toHaveValue(String(width! * height!));
});

test('numbers with a unit typed in the box, unit radios after the number and a unit list before it are filled from a selection, and Moodle keeps them', async () => {
  await goToPage(5);

  // The unit typed into the box: the plain box path, the text as the model wrote it.
  await answer(bySelection(PENCIL, 'How long is it in millimetres'), '{"answer":"150 mm"}', 'Ответ вставлен в поле');
  await expect(numberBox(PENCIL)).toHaveValue('150 mm');

  // Simple calculated with unit radios after the number: the values of this attempt and the visible units.
  const [litres, more] = await numbersIn(TANK);
  await answer(bySelection(TANK, 'How much water'), JSON.stringify({ number: String(litres! + more!), unitId: 'U1' }), 'Число и единица вписаны на странице');
  const user = lastUserContent();
  expect(user).toContain(`A tank holds ${litres} litres of water. Then ${more} more litres are poured in.`);
  expect(user).toContain('Единицы измерения (JSON):\n{"units":[{"id":"U1","text":"L"},{"id":"U2","text":"mL"}],"unitPosition":"after"}');
  expect(user).toContain('{"number":"12.5","unitId":"U1"}');
  expect(user).not.toMatch(/\{a\}|\{b\}|Answer:|Flag question|Marked out of|Not yet answered/);
  await expect(numberBox(TANK)).toHaveValue(String(litres! + more!));
  expect(await chosenUnit(TANK)).toBe('L');

  // A unit the question does not have changes nothing. The chat says why, and only an explicit retry asks again.
  await answer(bySelection(TRACK, 'How long is the track'), '{"number":"2.5","unitId":"U9"}', 'Модель указала несуществующий вариант');
  await expect(numberBox(TRACK)).toHaveValue('');
  expect(await chosenUnit(TRACK)).toBe('');
  expect(lastUserContent()).toContain('{"units":[{"id":"U1","text":"km"},{"id":"U2","text":"m"},{"id":"U3","text":"cm"}],"unitPosition":"after"}');
  await openChat();
  const reply = page.locator('.fa-answer').last();
  await expect(reply).toContainText('Модель указала вариант, которого нет в вопросе (единицы U9 нет в вопросе)');
  await reply.locator('summary', { hasText: 'Исходный ответ модели' }).click();
  await expect(reply.locator('.fa-raw__text')).toHaveText(provider.answer);
  const before = provider.requests.length;
  await page.waitForTimeout(800);
  expect(provider.requests).toHaveLength(before);
  await answer(() => reply.getByRole('button', { name: 'Повторить запрос' }).click(), '{"number":2.5,"unitId":"U1"}', 'Число и единица вписаны на странице');
  await expect(numberBox(TRACK)).toHaveValue('2.5');
  expect(await chosenUnit(TRACK)).toBe('km');

  // A number without its unit is ambiguous: FloatAI sends nothing and says why. Once the user clears it, FloatAI answers.
  await numberBox(TICKETS).fill('36');
  await answer(bySelection(TICKETS, 'total price'), '{"number":"36","unitId":"U1"}', 'Число уже введено, а единица не выбрана', 0);
  await numberBox(TICKETS).fill('');
  await answer(bySelection(TICKETS, 'total price'), '{"number":36,"unitId":"U1"}', 'Число и единица вписаны на странице');
  expect(lastUserContent()).toContain('{"units":[{"id":"U1","text":"€"},{"id":"U2","text":"$"}],"unitPosition":"before"}');
  await expect(numberBox(TICKETS)).toHaveValue('36');
  expect(await chosenUnit(TICKETS)).toBe('€');
  await openChat();
  await expect(page.locator('.fa-answer').last().locator('.fa-plain')).toHaveText('€ 36');

  await goToPage(6);
  await goToPage(5);
  await expect(numberBox(PENCIL)).toHaveValue('150 mm');
  await expect(numberBox(TANK)).toHaveValue(String(litres! + more!));
  expect(await chosenUnit(TANK)).toBe('L');
  await expect(numberBox(TRACK)).toHaveValue('2.5');
  expect(await chosenUnit(TRACK)).toBe('km');
  await expect(numberBox(TICKETS)).toHaveValue('36');
  expect(await chosenUnit(TICKETS)).toBe('€');
});

/** Click mode on page 6. The page came from "Next page" in selection mode, so the shortcut without a selection loads FloatAI. */
async function clickModeOnPage6(): Promise<void> {
  await saveSettings({ answerTrigger: 'click' });
  await goToPage(6);
  await page.evaluate(() => document.getSelection()?.removeAllRanges());
  await resetTitle();
  await pressShortcut();
  await expect.poll(actionTitle, { timeout: 15_000 }).toContain('Режим «По клику»: нажмите на текст вопроса');
}

test('in click mode true/false, calculated multichoice, checkboxes with one right answer and a simple calculated number are filled, and Moodle keeps them', async () => {
  await clickModeOnPage6();
  try {
    await answer(byClick(TRUE_FALSE_B), '{"answer":2}', 'Вариант отмечен на странице');
    expect(lastUserContent()).toContain('The Moon is larger than the Earth.\n\nВарианты ответа:\nВариант 1: True\nВариант 2: False');
    expect(await checked(TRUE_FALSE_B)).toEqual([false, true]);

    const [carriages, seats] = await numbersIn(SEATS);
    const product = positions(await choiceLabels(SEATS), (label) => Number(label) === carriages! * seats!);
    expect(product).toHaveLength(1);
    await answer(byClick(SEATS), JSON.stringify({ answer: product[0] }), 'Вариант отмечен на странице');
    expect(lastUserContent()).toContain(`A train has ${carriages} carriages with ${seats} seats each.`);
    expect(await checked(SEATS)).toEqual(only(3, product));

    const [limit] = await numbersIn(GREATER);
    const greater = positions(await choiceLabels(GREATER), (label) => Number(label) > limit!);
    expect(greater).toHaveLength(2);
    await answer(byClick(GREATER), JSON.stringify({ answers: greater }), 'Вариант отмечен на странице');
    expect(await checked(GREATER)).toEqual(only(4, greater));

    await answer(byClick(EVEN), '{"answers":[3]}', 'Вариант отмечен на странице');
    expect(await checked(EVEN)).toEqual([false, false, true, false]);

    const [x, y] = await numbersIn(PRODUCT);
    await answer(byClick(PRODUCT), JSON.stringify({ answer: String(x! * y!) }), 'Ответ вставлен в поле');
    expect(lastUserContent()).toContain(`What is ${x} multiplied by ${y}? Give only the number.`);
    await expect(numberBox(PRODUCT)).toHaveValue(String(x! * y!));

    await goToPage(7);
    await goToPage(6);
    expect(await checked(TRUE_FALSE_B)).toEqual([false, true]);
    expect(await checked(SEATS)).toEqual(only(3, product));
    expect(await checked(GREATER)).toEqual(only(4, greater));
    expect(await checked(EVEN)).toEqual([false, false, true, false]);
    await expect(numberBox(PRODUCT)).toHaveValue(String(x! * y!));
  } finally {
    await saveSettings({ answerTrigger: 'selection' });
  }
});

test('in click mode units before and after the number are filled, unit controls keep their clicks, the user’s unit stays, and Moodle keeps them', async () => {
  await clickModeOnPage6();
  try {
    // The unit typed into the box, before the number.
    await answer(byClick(NOTEBOOK), '{"answer":"$ 5"}', 'Ответ вставлен в поле');
    await expect(numberBox(NOTEBOOK)).toHaveValue('$ 5');

    // Calculated with a unit list after the number.
    const [speed, hours] = await numbersIn(RIDE);
    await answer(byClick(RIDE), JSON.stringify({ number: String(speed! * hours!), unitId: 'U1' }), 'Число и единица вписаны на странице');
    expect(lastUserContent()).toContain(`A cyclist rides at ${speed} km/h for ${hours} hours.`);
    expect(lastUserContent()).toContain('{"units":[{"id":"U1","text":"km"},{"id":"U2","text":"m"}],"unitPosition":"after"}');
    await expect(numberBox(RIDE)).toHaveValue(String(speed! * hours!));
    expect(await chosenUnit(RIDE)).toBe('km');

    // A click on a unit radio is the user's own choice and sends nothing. FloatAI then writes only the number next to it.
    const before = provider.requests.length;
    await page.locator(`${BOOK} .unitchoices label`).first().click();
    await page.locator(`${CAR} select`).click();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(1200);
    expect(provider.requests).toHaveLength(before);
    expect(await chosenUnit(BOOK)).toBe('£');
    await answer(byClick(BOOK), '{"number":"23","unitId":"U1"}', 'Число вписано на странице, ваша единица оставлена');
    expect(lastUserContent()).toContain('{"units":[{"id":"U1","text":"£"},{"id":"U2","text":"€"}],"unitPosition":"before","filled":"U1"}');
    await expect(numberBox(BOOK)).toHaveValue('23');
    expect(await chosenUnit(BOOK)).toBe('£');

    // The user picks a unit while the model works and takes it back: the reply is not applied.
    provider.delayMs = 2500;
    try {
      await answer(async () => {
        await byClick(CAR)();
        await expect.poll(() => provider.requests.length, { timeout: 5000 }).toBe(before + 2);
        await page.locator(`${CAR} select`).selectOption('km');
        await page.locator(`${CAR} select`).selectOption({ index: 0 });
      }, '{"number":"120","unitId":"U1"}', 'Ответ изменён вручную');
    } finally {
      provider.delayMs = 0;
    }
    await expect(numberBox(CAR)).toHaveValue('');
    expect(await chosenUnit(CAR)).toBe('');
    await answer(byClick(CAR), '{"number":"120","unitId":"U1"}', 'Число и единица вписаны на странице');
    await expect(numberBox(CAR)).toHaveValue('120');
    expect(await chosenUnit(CAR)).toBe('km');

    await goToPage(7);
    await goToPage(6);
    await expect(numberBox(NOTEBOOK)).toHaveValue('$ 5');
    await expect(numberBox(RIDE)).toHaveValue(String(speed! * hours!));
    expect(await chosenUnit(RIDE)).toBe('km');
    await expect(numberBox(BOOK)).toHaveValue('23');
    expect(await chosenUnit(BOOK)).toBe('£');
    await expect(numberBox(CAR)).toHaveValue('120');
    expect(await chosenUnit(CAR)).toBe('km');
  } finally {
    await saveSettings({ answerTrigger: 'selection' });
  }
});

test('a description gets no request in either mode', async () => {
  await goToPage(7);
  await answer(bySelection(END, 'nothing to answer'), '{"answer":1}', 'Это описание, а не вопрос: отвечать на него не нужно', 0);
  await saveSettings({ answerTrigger: 'click' });
  try {
    await page.waitForTimeout(300);
    // FloatAI sent nothing, so the selection is still there. A click that only clears a selection asks nothing.
    await page.evaluate(() => document.getSelection()?.removeAllRanges());
    await answer(byClick(END), '{"answer":1}', 'Это описание, а не вопрос: отвечать на него не нужно', 0);
  } finally {
    await saveSettings({ answerTrigger: 'selection' });
  }
});

// ——— "Select missing words" (page 8) ———

const SCIENCE = '.que.gapselect[id$="-29"]';
const TRAVEL = '.que.gapselect[id$="-30"]';
const CLOZE = '.que.multianswer[id$="-31"]';

/** The right text for each blank of the science passage, in passage order. */
const SCIENCE_RIGHT = ['100', '0', '2', '1', 'Mars'];
const TRAVEL_RIGHT = ['Rome', 'Madrid', 'Pacific'];

type ShownBlank = { options: string[]; chosen: string };

/** The blanks of a missing words question as the student sees them: the texts of each list and the chosen text. */
const shownBlanks = (question: string): Promise<ShownBlank[]> => page.locator(`${question} .qtext select`).evaluateAll((lists) => lists.map((list) => {
  const select = list as HTMLSelectElement;
  return {
    options: Array.from(select.options).slice(1).map((option) => option.text.trim()),
    chosen: select.selectedIndex > 0 ? select.options[select.selectedIndex]!.text.trim() : '',
  };
}));
const chosenTexts = async (question: string): Promise<string[]> => (await shownBlanks(question)).map(({ chosen }) => chosen);

/**
 * The reply a correct model gives: FloatAI numbers blanks B1… in passage order and gives each text one option ID in
 * the order the texts first appear. Moodle shuffles the lists for each attempt, so the test reads them from the page.
 */
function blanksFor(blanks: ShownBlank[], right: string[], skip: number[] = [], wrong: Record<number, string> = {}): string {
  const ids = new Map<string, string>();
  for (const { options } of blanks) for (const text of options) if (!ids.has(text)) ids.set(text, `O${ids.size + 1}`);
  const entries = blanks.flatMap((_, index) => (skip.includes(index) ? [] : [{ blankId: `B${index + 1}`, optionId: ids.get(wrong[index] ?? right[index]!)! }]));
  return JSON.stringify({ blanks: entries });
}

test('a missing words passage with groups and a table is filled from a few words, keeps the student’s blank, and Moodle keeps the choices', async () => {
  await goToPage(8);
  const blanks = await shownBlanks(SCIENCE);
  expect(blanks.map(({ options }) => [...options].sort())).toEqual([
    ['0', '100', '50'], ['0', '100', '50'], ['0', '1', '2'], ['0', '1', '2'], ['Mars', 'Venus'],
  ]);
  // The student has answered the freezing point already, wrongly. FloatAI keeps it.
  await page.locator(`${SCIENCE} .qtext select`).nth(1).selectOption({ label: '50' });
  const travel = await chosenTexts(TRAVEL);

  // Malformed output, and an option that belongs to another blank (Mars for a temperature), change nothing.
  await answer(bySelection(SCIENCE, 'water boils'), 'B1 is 100, B5 is Mars', 'Ответ модели не в нужном формате');
  await answer(bySelection(SCIENCE, 'water boils'), blanksFor(blanks, SCIENCE_RIGHT, [1], { 0: 'Mars' }), 'Модель указала несуществующий вариант');
  expect(await chosenTexts(SCIENCE)).toEqual(['', '50', '', '', '']);

  await answer(bySelection(SCIENCE, 'water boils'), blanksFor(blanks, SCIENCE_RIGHT, [1]), 'Пропуски заполнены на странице');
  const user = lastUserContent();
  expect(user).toContain('At sea level, water boils at [B1] degrees Celsius and freezes at [B2] degrees Celsius.');
  expect(user).toContain('Planet | Moons');
  expect(user).toContain('Mars | [B3]');
  expect(user).toContain('Earth | [B4]');
  expect(user).toContain('The planet known as the Red Planet is [B5].');
  expect(user).toMatch(/\{"id":"B2","options":\["O\d","O\d","O\d"\],"filled":"O\d"\}/);
  expect(user).not.toMatch(/Blank \d|Flag question|Marked out of|Not yet answered|Capital of Italy|capital of France|sesskey|Finish attempt/i);

  const expected = SCIENCE_RIGHT.map((text, index) => (index === 1 ? '50' : text));
  expect(await chosenTexts(SCIENCE)).toEqual(expected);
  expect(await chosenTexts(TRAVEL)).toEqual(travel);
  expect(page.url()).toContain('attempt.php');
  expect(currentPage()).toBe(8);

  // The chat shows each blank with the chosen text.
  await openChat();
  const reply = page.locator('.fa-answer').last();
  await expect(reply).toContainText('Пропуск → выбранный вариант.');
  await expect(reply.locator('.fa-plain')).toHaveText('[B1] → 100\n[B3] → 2\n[B4] → 1\n[B5] → Mars');

  // Moodle renders the saved choices on the server after the student leaves the page and comes back.
  await goToPage(7);
  await goToPage(8);
  expect(await chosenTexts(SCIENCE)).toEqual(expected);
});

test('in click mode a missing words passage asks once, lists keep their clicks, a change while waiting wins, and Cloze is left alone', async () => {
  await saveSettings({ answerTrigger: 'click' });
  try {
    await goToPage(8);
    // The page came from "Next page" in selection mode, so FloatAI is not on it yet. The shortcut without a selection loads it.
    await page.evaluate(() => document.getSelection()?.removeAllRanges());
    await pressShortcut();
    await expect.poll(actionTitle, { timeout: 15_000 }).toContain('Режим «По клику»: нажмите на текст вопроса');
    const blanks = await shownBlanks(TRAVEL);
    const science = await chosenTexts(SCIENCE);
    const lists = page.locator(`${TRAVEL} .qtext select`);
    const before = provider.requests.length;

    // Opening a list sends nothing.
    await lists.first().click();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(1200);
    expect(provider.requests).toHaveLength(before);
    // The neighbouring Cloze stays untouched while the user interacts with gapselect.
    expect(await page.locator(`${CLOZE} select`).evaluate((select) => (select as HTMLSelectElement).selectedIndex)).toBe(0);
    await expect(page.locator(`${CLOZE} input[type="text"]`)).toHaveValue('');

    // The student picks an option while the model works and takes it back: the reply is not applied.
    provider.answer = blanksFor(blanks, TRAVEL_RIGHT);
    provider.delayMs = 2500;
    try {
      await resetTitle();
      await byClick(TRAVEL)();
      await expect.poll(() => provider.requests.length, { timeout: 5000 }).toBe(before + 1);
      await lists.nth(2).selectOption({ label: 'Atlantic' });
      await lists.nth(2).selectOption({ index: 0 });
      await expect.poll(actionTitle, { timeout: 15_000 }).toContain('Ответ изменён вручную');
    } finally {
      provider.delayMs = 0;
    }
    expect(await chosenTexts(TRAVEL)).toEqual(['', '', '']);

    await answer(byClick(TRAVEL), blanksFor(blanks, TRAVEL_RIGHT), 'Пропуски заполнены на странице');
    expect(await chosenTexts(TRAVEL)).toEqual(TRAVEL_RIGHT);
    expect(await chosenTexts(SCIENCE)).toEqual(science);
    expect(lastUserContent()).toContain('The capital of Italy is [B1], and the capital of Spain is [B2].\nThe largest ocean on Earth is the [B3] Ocean.');

    await goToPage(7);
    await goToPage(8);
    expect(await chosenTexts(TRAVEL)).toEqual(TRAVEL_RIGHT);
  } finally {
    await saveSettings({ answerTrigger: 'selection' });
  }
});

const CLOZE_SELECTION = '.que.multianswer[id$="-32"]';
const CLOZE_CLICK = '.que.multianswer[id$="-33"]';

async function clozeState(selector: string): Promise<string[][]> {
  return page.locator(selector).evaluate((root) => {
    const groups = new Map<string, (HTMLInputElement | HTMLSelectElement)[]>();
    for (const c of root.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input:not([type="hidden"]),select')) {
      const key = /sub(\d+)_/.exec(c.name)?.[1];
      if (key) groups.set(key, [...(groups.get(key) ?? []), c]);
    }
    return [...groups.values()].map((controls) => {
      const c = controls[0]!;
      if (c instanceof HTMLSelectElement) return [c.selectedIndex ? c.options[c.selectedIndex]!.text.trim() : ''];
      if (c.type === 'text') return [c.value];
      return controls.filter((c) => c instanceof HTMLInputElement && c.checked).map((c) => c.labels![0]!.textContent!.trim());
    });
  });
}

const CLOZE_RIGHT = [['Paris'], ['5'], ['Mars'], ['True'], ['False'], ['2', '5'], ['4', '9']];
for (const [selector, mode] of [[CLOZE_SELECTION, 'selection'], [CLOZE_CLICK, 'click']] as const) {
  test(`Cloze mixed text, number, list, radios and checkbox groups persist in ${mode} mode`, async () => {
    await goToPage(9);
    await saveSettings({ answerTrigger: mode });
    if (mode === 'click') {
      // This stand is HTTP, outside HTTPS automatic startup. Activate the new document explicitly.
      await page.evaluate(() => document.getSelection()?.removeAllRanges());
      await pressShortcut();
      await expect(page.locator('floatai-root')).toHaveCount(1);
    }
    const result = JSON.stringify({ parts: [
      { partId: 'P1', value: 'Paris' }, { partId: 'P2', value: '5' }, { partId: 'P3', optionIds: ['O2'] },
      { partId: 'P4', optionIds: ['O5'] }, { partId: 'P5', optionIds: ['O6'] },
      { partId: 'P6', optionIds: ['O8', 'O10'] }, { partId: 'P7', optionIds: ['O12', 'O14'] },
    ] });
    const start = async (): Promise<void> => {
      if (mode === 'selection') { await selectWords(selector, 'capital of France', '.formulation'); await pressShortcut(); }
      else {
        await page.evaluate(() => document.getSelection()?.removeAllRanges());
        await page.locator(`${selector} .formulation p`).first().click({ position: { x: 4, y: 6 } });
      }
    };
    await answer(start, '{"parts":[]}', 'Модель указала несуществующий вариант');
    expect((await clozeState(selector)).flat().filter(Boolean)).toEqual([]);
    await answer(start, result, 'Cloze заполнен на странице');
    expect(await clozeState(selector)).toEqual(CLOZE_RIGHT);
    expect(lastUserContent()).not.toMatch(/sequencecheck|Answer \d|Not yet answered|Flag question|sesskey/);
    await expect(page.locator('.fa-window, .fa-mini')).toHaveCount(0);
    await goToPage(8); await goToPage(9);
    expect(await clozeState(selector)).toEqual(CLOZE_RIGHT);
    await saveSettings({ answerTrigger: 'selection' });
  });
}

for (const [number, slot, mode] of [[10, 34, 'selection'], [11, 35, 'click']] as const) {
  test(`core Ordering moves through its ${mode === 'selection' ? 'vertical' : 'horizontal'} widget and Moodle saves the order`, async () => {
    await goToPage(number);
    await saveSettings({ answerTrigger: mode });
    const selector = `.que.ordering[id$="-${slot}"]`;
    await expect(page.locator(`${selector} ul.sortablelist.active`)).toHaveCount(1);
    if (mode === 'click') {
      await page.evaluate(() => document.getSelection()?.removeAllRanges());
      await pressShortcut();
      await expect(page.locator('floatai-root')).toHaveCount(1);
    }
    const shown = await page.locator(`${selector} ul.sortablelist > li [data-itemcontent]`).allTextContents();
    const wanted = [...shown].sort((a, b) => Number(a) - Number(b));
    const reply = JSON.stringify({ order: wanted.map((text) => `I${shown.indexOf(text) + 1}`) });
    const start = mode === 'selection' ? bySelection(selector, 'ascending order') : async (): Promise<void> => {
      await page.evaluate(() => document.getSelection()?.removeAllRanges());
      await page.locator(`${selector} .qtext p`).first().click({ position: { x: 4, y: 6 } });
    };
    await answer(start, '{"order":["I1","I1","I1","I1"]}', 'Модель указала несуществующий вариант');
    expect(await page.locator(`${selector} [data-itemcontent]`).allTextContents()).toEqual(shown);
    await answer(start, reply, 'Элементы упорядочены на странице');
    expect(await page.locator(`${selector} [data-itemcontent]`).allTextContents()).toEqual(wanted);
    const serialized = await page.locator(selector).evaluate((root) => ({
      ids: Array.from(root.querySelectorAll('ul.sortablelist > li'), (li) => li.id).join(','),
      response: Array.from(root.querySelectorAll<HTMLInputElement>('input[type="hidden"]')).find((c) => /_response_\d+$/.test(c.name))!.value,
    }));
    expect(serialized.response).toBe(serialized.ids);
    expect(lastUserContent()).not.toMatch(/ordering_item_|sequencecheck|sesskey|q\d+:\d+_response/);
    await goToPage(number - 1); await goToPage(number);
    expect(await page.locator(`${selector} [data-itemcontent]`).allTextContents()).toEqual(wanted);
    await saveSettings({ answerTrigger: 'selection' });
  });
}

for (const [number, slot, mode] of [[12, 36, 'selection'], [13, 37, 'click']] as const) {
  test(`image drag labels use public slots in ${mode} mode and Moodle saves their native values`, async () => {
    await goToPage(number);
    const selector = `.que.ddimageortext[id$="-${slot}"]`;
    await expect(page.locator(`${selector} .dropzone`)).toHaveCount(2);
    await expect(page.locator(`${selector} .draghome.unplaced:not(.dragplaceholder)`)).toHaveCount(mode === 'selection' ? 3 : 2);
    await saveSettings({ answerTrigger: mode });
    if (mode === 'click') {
      await page.evaluate(() => document.getSelection()?.removeAllRanges());
      await pressShortcut(); await expect(page.locator('floatai-root')).toHaveCount(1);
    }
    const start = mode === 'selection' ? bySelection(selector, 'above the circle') : async (): Promise<void> => {
      await page.evaluate(() => document.getSelection()?.removeAllRanges()); await byClick(selector)();
    };
    await answer(start, '{"matches":{"S1":"I1"}}', 'Модель указала несуществующий вариант');
    await answer(start, mode === 'selection' ? '{"matches":{"S1":"I1","S2":"I2"}}' : '{"matches":{"S1":"I1","S2":"I1"}}', 'Элементы расставлены на странице');
    expect(await placeValues(selector)).toEqual(mode === 'selection' ? ['1', '2'] : ['1', '1']);
    const user = lastUserContent();
    expect(user).toContain('Координаты x,y');
    expect(user).not.toMatch(/fieldname|xleft|ytop|q\d+:\d+_p|correctresponse/);
    const content = provider.requests.at(-1)!.body.messages!.find((m) => m.role === 'user')!.content;
    expect(Array.isArray(content) && content.some((p: { type?: string }) => p.type === 'image_url')).toBe(true);
    await goToPage(number - 1); await goToPage(number);
    expect(await placeValues(selector)).toEqual(mode === 'selection' ? ['1', '2'] : ['1', '1']);
    await saveSettings({ answerTrigger: 'selection' });
  });
}

for (const [number, slot, mode] of [[14, 38, 'selection'], [15, 39, 'click']] as const) {
  test(`markers use visible-image points in ${mode} mode and Moodle saves each native coordinate`, async () => {
    await goToPage(number);
    const selector = `.que.ddmarker[id$="-${slot}"]`;
    await expect(page.locator(`${selector} .draghomes .marker.unneeded:not(.dragplaceholder)`)).toHaveCount(mode === 'selection' ? 2 : 1);
    await saveSettings({ answerTrigger: mode });
    if (mode === 'click') {
      await page.evaluate(() => document.getSelection()?.removeAllRanges()); await pressShortcut();
      await expect(page.locator('floatai-root')).toHaveCount(1);
    }
    const start = mode === 'selection' ? bySelection(selector, 'centre of the circle') : async (): Promise<void> => {
      await page.evaluate(() => document.getSelection()?.removeAllRanges()); await byClick(selector)();
    };
    const placements = mode === 'selection' ? [{ markerId: 'M1', points: [{ x: 0.25, y: 0.55 }] }, { markerId: 'M2', points: [{ x: 0.75, y: 0.55 }] }]
      : [{ markerId: 'M1', points: [{ x: 0.25, y: 0.55 }, { x: 0.75, y: 0.55 }] }];
    await answer(start, '{"placements":[]}', 'Модель указала несуществующий вариант');
    await answer(start, JSON.stringify({ placements }), 'Маркеры размещены на изображении');
    const coords = async (): Promise<number[][]> => page.locator(`${selector} .ddform input.choices`).evaluateAll((inputs) =>
      inputs.flatMap((input) => (input as HTMLInputElement).value.split(';').filter(Boolean).map((s) => s.split(',').map(Number))));
    const actual = await coords();
    expect(actual).toHaveLength(2);
    for (const [i, p] of actual.entries()) {
      expect(Math.abs(p[0]! - (i ? 300 : 100))).toBeLessThanOrEqual(3);
      expect(Math.abs(p[1]! - 110)).toBeLessThanOrEqual(3);
    }
    expect(lastUserContent()).not.toMatch(/"shape"|"coords"|100,110|300,110|q\d+:\d+_c\d/);
    await goToPage(number - 1); await goToPage(number);
    const saved = await coords();
    expect(saved).toEqual(actual);
    await saveSettings({ answerTrigger: 'selection' });
  });
}

const ESSAY_DRAFT = 'Clear explanations help readers understand important ideas.';
for (const [number, slot, mode, rich] of [[16, 40, 'selection', false], [17, 41, 'click', false], [18, 42, 'selection', true], [19, 43, 'click', true]] as const) {
  test(`essay ${rich ? 'Tiny 7.3' : 'plain/monospaced'} draft persists in ${mode} mode on page ${number}`, async () => {
    await goToPage(number);
    await saveSettings({ answerTrigger: mode });
    const selector = `.que.essay[id$="-${slot}"]`;
    const field = page.locator(`${selector} .answer textarea`);
    const frame = page.frameLocator(`${selector} iframe.tox-edit-area__iframe`).locator('body#tinymce');
    if (rich) await expect(frame).toHaveAttribute('contenteditable', 'true');
    if (mode === 'click') {
      await page.evaluate(() => document.getSelection()?.removeAllRanges()); await pressShortcut();
      await expect(page.locator('floatai-root')).toHaveCount(1);
    }
    const start = mode === 'selection' ? bySelection(selector, 'clear explanations') : async (): Promise<void> => {
      await page.evaluate(() => document.getSelection()?.removeAllRanges()); await byClick(selector)();
    };
    await answer(start, '{"text":"Too short"}', 'Модель указала несуществующий вариант');
    await expect(field).toHaveValue('');
    // A real user edit in the frame, then deleting it, must cancel a pending reply too.
    if (rich) {
      provider.delayMs = 1800;
      provider.answer = JSON.stringify({ text: ESSAY_DRAFT });
      const before = provider.requests.length;
      await resetTitle(); await start();
      await expect.poll(() => provider.requests.length).toBe(before + 1);
      await frame.fill('My own draft'); await frame.fill('');
      await page.locator(`${selector} .qtext`).click({ position: { x: 4, y: 6 } });
      await expect.poll(actionTitle, { timeout: 15000 }).toContain('Черновик изменён вручную');
      provider.delayMs = 0;
      await expect(field).toHaveValue('');
    }
    await answer(start, JSON.stringify({ text: ESSAY_DRAFT }), 'Черновик эссе вставлен');
    if (rich) {
      await expect(frame).toHaveText(ESSAY_DRAFT);
      // The extension never writes this hidden textarea: Moodle Tiny saves it on native blur.
      await expect(field).toHaveValue(`<p>${ESSAY_DRAFT}</p>`);
    } else await expect(field).toHaveValue(ESSAY_DRAFT);
    expect(lastUserContent()).not.toMatch(/PRIVATE GRADER|sequencecheck|sesskey|_answer/);
    await expect(page.locator('.fa-window, .fa-mini')).toHaveCount(0);
    await goToPage(number - 1); await goToPage(number);
    if (rich) { await expect(frame).toHaveText(ESSAY_DRAFT); await expect(field).toHaveValue(`<p>${ESSAY_DRAFT}</p>`); }
    else await expect(field).toHaveValue(ESSAY_DRAFT);
    // Reloaded/resumed drafts are protected before another paid request.
    await answer(bySelection(selector, 'clear explanations'), JSON.stringify({ text: ESSAY_DRAFT }), rich ? 'Черновик или шаблон редактора уже заполнен' : 'Текст эссе или шаблон уже заполнен', 0);
    await saveSettings({ answerTrigger: 'selection' });
  });
}

test('essay response templates and attachment-only questions are left for manual work', async () => {
  await goToPage(20); await saveSettings({ answerTrigger: 'selection' });
  const template = '.que.essay[id$="-44"]', file = '.que.essay[id$="-45"]';
  await answer(bySelection(template, 'clear explanations'), '{"text":"Replace template"}', 'Текст эссе или шаблон уже заполнен', 0);
  await expect(page.locator(`${template} textarea`)).toHaveValue('Keep this starter.');
  await answer(bySelection(file, 'clear explanations'), '{"text":"Upload"}', 'Этот редактор эссе пока не поддерживается', 0);
});

test('native MathML fraction reaches the model without flattening and the answer persists', async () => {
  await goToPage(21); await saveSettings({ answerTrigger: 'selection' });
  const selector = '.que.shortanswer[id$="-46"]';
  await expect(page.locator(`${selector} math mfrac`)).toHaveCount(1);
  await answer(bySelection(selector, 'Solve for x'), '{"answer":"5"}', 'Ответ вставлен в поле');
  expect(lastUserContent()).toContain('(3 x + 5)/(2) = 10');
  await expect(page.locator(`${selector} input[type="text"]`)).toHaveValue('5');
  await goToPage(20); await goToPage(21);
  await expect(page.locator(`${selector} input[type="text"]`)).toHaveValue('5');
});

// Runs last: it finishes the attempt, as the student would with Moodle's own buttons.
test('on the review page a missing words question is read-only and FloatAI sends nothing', async () => {
  await goToPage(8);
  const attempt = new URL(page.url()).searchParams.get('attempt');
  await page.goto(`${stand.url}/mod/quiz/summary.php?attempt=${attempt}&cmid=${quizId}`);
  await page.locator('button:has-text("Submit all and finish"), input[value="Submit all and finish"]').first().click();
  await page.locator('.modal-footer button:has-text("Submit all and finish")').click();
  await page.waitForURL((url) => url.pathname.endsWith('/review.php'));
  await page.goto(`${stand.url}/mod/quiz/review.php?attempt=${attempt}&cmid=${quizId}&page=7`);
  await expect(page.locator('body#page-mod-quiz-review')).toHaveCount(1);
  const saved = await chosenTexts(SCIENCE);
  expect(saved).toEqual(SCIENCE_RIGHT.map((text, index) => (index === 1 ? '50' : text)));
  await expect(page.locator(`${SCIENCE} .qtext select`).first()).toBeDisabled();

  await answer(bySelection(SCIENCE, 'water boils'), blanksFor(await shownBlanks(SCIENCE), SCIENCE_RIGHT), 'Вопрос открыт только для просмотра', 0);
  expect(await chosenTexts(SCIENCE)).toEqual(saved);
});
