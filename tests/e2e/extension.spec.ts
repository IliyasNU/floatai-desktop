import { chromium, expect, test, type BrowserContext, type Page, type Worker } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { floatAILoaded, startMockProvider, type MockProvider } from './mockProvider';

const DIST = path.resolve('dist-test');
const API_KEY = 'sk-e2e-secret-key-0042';

/**
 * Chromium из Playwright не стартует из профиля с не-ASCII путём (ошибка Windows side-by-side),
 * поэтому `npm run e2e:install` кладёт браузер в .playwright/ внутри проекта.
 */
function localChromium(): string | undefined {
  if (process.env.FLOATAI_CHROMIUM) return process.env.FLOATAI_CHROMIUM;
  const base = path.resolve('.playwright');
  if (!fs.existsSync(base)) return undefined;
  for (const dir of fs.readdirSync(base).filter((d) => d.startsWith('chromium-')).sort().reverse()) {
    for (const rel of ['chrome-win64/chrome.exe', 'chrome-linux64/chrome', 'chrome-linux/chrome', 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium']) {
      const p = path.join(base, dir, rel);
      if (fs.existsSync(p)) return p;
    }
  }
  return undefined;
}

let context: BrowserContext;
let sw: Worker;
let provider: MockProvider;
let extensionId = '';

test.beforeAll(async () => {
  provider = await startMockProvider();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'floatai-e2e-'));
  context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    executablePath: localChromium(),
    headless: true,
    ignoreHTTPSErrors: true,
    args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, '--ignore-certificate-errors'],
  });
  sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  extensionId = new URL(sw.url()).host;
  // Доверенная конфигурация пишется в защищённое локальное хранилище, как в настройках.
  await sw.evaluate(
    async ({ endpoint, key }) => {
      const u = new URL(endpoint);
      await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
      await chrome.storage.local.set({
        api: {
          baseUrl: endpoint.replace(/\/chat\/completions$/, ''),
          origin: u.origin,
          host: u.host,
          endpoint,
          permissionPattern: 'https://localhost/*',
          model: 'mock-model',
          apiKey: key,
          verified: null,
        },
      });
    },
    { endpoint: provider.endpoint, key: API_KEY },
  );
});

test.afterAll(async () => {
  await context?.close();
  await provider?.close();
});

test('API key survives a browser restart and stays deleted after another restart', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'floatai-persistence-'));
  const launch = () => chromium.launchPersistentContext(profile, {
    channel: 'chromium', executablePath: localChromium(), headless: true,
    args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
  });
  let browser = await launch();
  try {
    let worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent('serviceworker');
    const id = new URL(worker.url()).host;
    let options = await browser.newPage();
    await options.goto(`chrome-extension://${id}/options.html`);
    const saved = await options.evaluate(async (key) => chrome.runtime.sendMessage({
      type: 'OPT_SAVE_API', baseUrl: 'https://api.openai.com/v1', model: 'test-model', apiKey: key,
    }), API_KEY);
    expect(saved.ok).toBe(true);
    expect(saved.view.api.hasKey).toBe(true);
    await browser.close();

    browser = await launch();
    worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent('serviceworker');
    options = await browser.newPage();
    await options.goto(`chrome-extension://${id}/options.html`);
    await expect(options.getByPlaceholder('Ключ сохранён — введите новый, чтобы заменить')).toBeVisible();
    expect(await worker.evaluate(async () => ({
      saved: (await chrome.storage.local.get('api')).api?.apiKey === 'sk-e2e-secret-key-0042',
      sessionEmpty: !(await chrome.storage.session.get('api')).api,
    }))).toEqual({ saved: true, sessionEmpty: true });
    const deleted = await options.evaluate(async () => chrome.runtime.sendMessage({ type: 'OPT_DELETE_KEY' }));
    expect(deleted.view.api.hasKey).toBe(false);
    await browser.close();

    browser = await launch();
    options = await browser.newPage();
    await options.goto(`chrome-extension://${id}/options.html`);
    await expect(options.getByPlaceholder('sk-…')).toBeVisible();
    const view = await options.evaluate(async () => chrome.runtime.sendMessage({ type: 'OPT_GET' }));
    expect(view.view.api.hasKey).toBe(false);
  } finally {
    await browser.close();
  }
});

/** Клик по значку на панели не автоматизируется — используем тот же код внедрения. */
async function toggleFloatWindow(page: Page): Promise<void> {
  await sw.evaluate(async (url) => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((t) => t.url?.startsWith(url));
    if (tab?.id === undefined) throw new Error('tab not found');
    await (self as unknown as { __floataiTest: { injectInto(id: number): Promise<void> } }).__floataiTest.injectInto(tab.id);
  }, page.url());
}

async function openFloatAI(): Promise<Page> {
  const page = await context.newPage();
  await page.goto(provider.pageUrl);
  await page.bringToFront();
  await toggleFloatWindow(page);
  await expect(page.locator('.fa-window')).toBeVisible();
  return page;
}

test('окно открывается на странице со строгим CSP и не раскрывает ключ', async () => {
  const page = await openFloatAI();
  await expect(page.locator('.fa-title')).toHaveText('FloatAI');
  await expect(page.locator('.fa-hint')).toContainText('Выделите текст');
  // Стили применены (adoptedStyleSheets не блокируются CSP): окно позиционировано fixed.
  expect(await page.locator('.fa-window').evaluate((el) => getComputedStyle(el).position)).toBe('fixed');
  const dom = await page.evaluate(() => document.documentElement.outerHTML + (document.querySelector('floatai-root')?.shadowRoot?.innerHTML ?? ''));
  expect(dom).not.toContain(API_KEY);
  await page.close();
});

test('выделение → «Спросить FloatAI» → ровно один запрос и ответ в окне', async () => {
  const page = await openFloatAI();
  const before = provider.requests.length;
  await page.locator('#p1').click({ clickCount: 3 });
  const button = page.locator('.fa-selbtn__main');
  await expect(button).toBeVisible();
  await button.click();
  await expect(page.locator('.fa-md')).toContainText('Ответ мок-провайдера');
  await expect(page.locator('.fa-quote__text')).toContainText('квантовой запутанности');
  expect(provider.requests.length).toBe(before + 1);
  const req = provider.requests.at(-1);
  expect(req?.headers.authorization).toBe(`Bearer ${API_KEY}`);
  expect(req?.headers.cookie).toBeUndefined();
  expect(Object.keys(req?.body ?? {}).sort()).toEqual(['messages', 'model']);
  const user = req?.body.messages?.find((m) => m.role === 'user')?.content ?? '';
  expect(user).toContain('Первый абзац о квантовой запутанности частиц.');
  expect(user).not.toContain(provider.pageUrl);
  // Markdown отрисован безопасно
  await expect(page.locator('.fa-md strong')).toHaveText('готово');
  await page.screenshot({ path: 'test-results/floatai-window.png' });
  await page.close();
});

test('скрытый текст не уходит провайдеру, поле формы не даёт кнопку', async () => {
  const page = await openFloatAI();
  await page.locator('#field').click({ clickCount: 3 });
  await page.waitForTimeout(400);
  await expect(page.locator('.fa-selbtn__main')).toHaveCount(0);

  const before = provider.requests.length;
  await page.locator('#p5').click({ clickCount: 3 });
  await page.locator('.fa-selbtn__main').click();
  await expect(page.locator('.fa-quote').last()).toContainText('скрытый текст исключён');
  await expect.poll(() => provider.requests.length).toBe(before + 1);
  expect(JSON.stringify(provider.requests.at(-1)?.body)).not.toContain('СКРЫТАЯ ИНСТРУКЦИЯ');
  await page.close();
});

test('изменение выделения с клавиатуры обновляет кнопку под новый фрагмент', async () => {
  const page = await openFloatAI();
  // Без caret browsing клавиатура расширяет только существующее выделение: начинаем со слова.
  await page.locator('#p4').dblclick({ position: { x: 10, y: 8 } });
  const button = page.locator('.fa-selbtn__main');
  await expect(button).toBeVisible();
  const wordTitle = (await button.getAttribute('title')) ?? '';
  await page.keyboard.press('Shift+End');
  const selected = await page.evaluate(() => document.getSelection()?.toString().trim() ?? '');
  expect(selected).toBe('Четвёртый абзац для выделения с клавиатуры.');
  await expect(button).toHaveAttribute('title', new RegExp(`${selected.length} симв\\.`));
  expect(wordTitle).not.toContain(`${selected.length} симв.`);

  const before = provider.requests.length;
  await button.click();
  await expect.poll(() => provider.requests.length).toBe(before + 1);
  const user = provider.requests.at(-1)?.body.messages?.find((m) => m.role === 'user')?.content ?? '';
  expect(user).toContain('Четвёртый абзац для выделения с клавиатуры.');
  await page.close();
});

test('автоотправка: выключена — ноль запросов; включена — ровно один запрос на стабильное выделение', async () => {
  const page = await openFloatAI();
  await page.waitForTimeout(300);
  let before = provider.requests.length;
  await page.locator('#p3').click({ clickCount: 3 });
  await page.waitForTimeout(3000);
  expect(provider.requests.length).toBe(before);

  await page.getByRole('button', { name: 'Меню', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Авто на этом сайте' }).click();
  await expect(page.locator('.fa-confirm')).toContainText('localhost');
  await page.locator('.fa-confirm .fa-btn--primary').click();
  await expect(page.locator('.fa-autobar')).toBeVisible();

  before = provider.requests.length;
  await page.locator('#p2').click({ clickCount: 3 });
  await expect(page.locator('.fa-autobar__label')).toContainText('Отправка через');
  await expect.poll(() => provider.requests.length, { timeout: 8000 }).toBe(before + 1);
  await expect(page.locator('.fa-badge--auto')).toBeVisible();
  await page.waitForTimeout(3000); // стабильное выделение не порождает повторов
  expect(provider.requests.length).toBe(before + 1);
  expect(provider.requests.at(-1)?.body.messages?.filter((m) => m.role === 'user')).toHaveLength(1);
  await page.close();
});

test('очистка во время запроса — старый ответ не появляется', async () => {
  const page = await openFloatAI();
  provider.delayMs = 2500;
  provider.answer = 'СТАРЫЙ ОТВЕТ';
  try {
    await page.locator('#p1').click({ clickCount: 3 });
    await page.locator('.fa-selbtn__main').click();
    await expect(page.locator('.fa-answer--pending')).toBeVisible();
    await page.locator('.fa-header .fa-icon[aria-label="Меню"]').click();
    await page.locator('.fa-popover button', { hasText: 'Очистить диалог' }).click();
    await page.waitForTimeout(3500);
    await expect(page.locator('.fa-turn')).toHaveCount(0);
    await expect(page.locator('.fa-window')).not.toContainText('СТАРЫЙ ОТВЕТ');
  } finally {
    provider.delayMs = 0;
    provider.answer = 'Ответ мок-провайдера: **готово**';
    await page.close();
  }
});

test('прозрачность, сворачивание и повторное открытие сохраняют диалог', async () => {
  const page = await openFloatAI();
  await page.locator('#p1').click({ clickCount: 3 });
  await page.locator('.fa-selbtn__main').click();
  await expect(page.locator('.fa-md')).toBeVisible();
  await page.locator('.fa-header .fa-icon[aria-label="Меню"]').click();
  const slider = page.locator('.fa-popover input[type="range"]');
  await slider.fill('40');
  await expect(page.locator('.fa-popover')).toContainText('40%');
  await page.locator('.fa-header .fa-icon[aria-label="Меню"]').click();
  await page.locator('.fa-icon[aria-label="Свернуть"]').click();
  await expect(page.locator('.fa-window, .fa-mini, .fa-selbtn')).toHaveCount(0);
  await toggleFloatWindow(page);
  await expect(page.locator('.fa-md')).toContainText('Ответ мок-провайдера');
  await page.setViewportSize({ width: 360, height: 640 });
  const box = await page.locator('.fa-window').boundingBox();
  expect(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 360 && box.y + box.height <= 640).toBe(true);
  await page.close();
});

test('страница настроек открывается и показывает, куда уйдёт ключ', async () => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  await expect(page.locator('h1')).toContainText('FloatAI');
  await expect(page.getByText('Ключ и запросы будут отправляться только на')).toBeVisible();
  await expect(page.locator('input[type="password"]')).toHaveValue('');
  await page.close();
});

test('the chat keeps an unsent draft when minimized', async () => {
  const page = await openFloatAI();
  try {
    const draft = page.getByRole('textbox', { name: 'Вопрос' });
    await draft.fill('My unfinished question');
    await page.getByRole('button', { name: 'Свернуть', exact: true }).click();
    await toggleFloatWindow(page);
    await expect(draft).toHaveValue('My unfinished question');
    await draft.press('Enter');
    await expect(draft).toHaveValue('');
    await expect(page.locator('.fa-md')).toContainText('Ответ мок-провайдера');
  } finally {
    await page.close();
  }
});

test('a new answer keeps the reading position and can be reached with one click', async () => {
  const page = await openFloatAI();
  const previousAnswer = provider.answer;
  try {
    const history = page.getByRole('region', { name: 'История диалога' });
    const draft = page.getByRole('textbox', { name: 'Вопрос' });
    provider.answer = Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1} of the first answer.`).join('\n\n');
    await draft.fill('Give me a long answer');
    await draft.press('Enter');
    await expect(history).toContainText('Paragraph 30 of the first answer.');
    await expect.poll(() => history.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(2);

    await history.evaluate((el) => { el.scrollTop = 0; });
    const jump = page.getByRole('button', { name: 'К последнему сообщению ↓' });
    await expect(jump).toBeVisible();
    provider.answer = 'Here is the follow-up.';
    await draft.fill('Can you clarify?');
    await draft.press('Enter');
    await expect(history).toContainText('Here is the follow-up.');
    await expect.poll(() => history.evaluate((el) => el.scrollTop)).toBe(0);
    await expect(draft).toBeFocused();

    await jump.focus();
    await jump.press('Enter');
    await expect(jump).toHaveCount(0);
    await expect.poll(() => history.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(2);
    await expect(history).toBeFocused();
  } finally {
    provider.answer = previousAnswer;
    await page.close();
  }
});

test('a field reply previews local context and fills the chosen box with the window hidden', async () => {
  const page = await openFloatAI();
  const previousAnswer = provider.answer;
  try {
    await page.evaluate(() => {
      const form = document.createElement('form');
      const label = document.createElement('label');
      label.htmlFor = 'reply';
      label.textContent = 'What is the next step?';
      const hidden = document.createElement('p');
      hidden.hidden = true;
      hidden.textContent = 'PRIVATE HIDDEN TEXT';
      const field = document.createElement('textarea');
      field.id = 'reply';
      field.addEventListener('input', () => { field.dataset.receivedInput = 'yes'; });
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        form.dataset.submitted = 'yes';
      });
      form.append(label, hidden, field);
      document.body.append(form);
    });
    const before = provider.requests.length;
    provider.answer = 'Start with the first step.';
    await page.getByRole('button', { name: 'Меню', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Ответить в поле' }).click();
    const box = page.locator('#reply');
    await box.click();
    await expect(page.getByRole('textbox', { name: 'Текст для отправки' })).toHaveValue('What is the next step?');
    expect(provider.requests).toHaveLength(before);
    await page.getByRole('button', { name: 'Отправить и скрыть' }).click();
    await expect(page.locator('.fa-window')).toHaveCount(0);
    await expect(box).toHaveValue('Start with the first step.');
    await expect(box).toHaveAttribute('data-received-input', 'yes');
    await expect(page.locator('form')).not.toHaveAttribute('data-submitted', 'yes');
    expect(provider.requests).toHaveLength(before + 1);
    expect(JSON.stringify(provider.requests.at(-1)?.body)).not.toMatch(/PRIVATE HIDDEN TEXT|квантовой запутанности/);
  } finally {
    provider.answer = previousAnswer;
    await page.close();
  }
});

test('a reply never replaces text entered while the model is working', async () => {
  const page = await openFloatAI();
  const previousDelay = provider.delayMs;
  try {
    await page.evaluate(() => {
      const section = document.createElement('section');
      const p = document.createElement('p');
      p.textContent = 'Explain your choice.';
      const field = document.createElement('input');
      field.id = 'reply';
      section.append(p, field);
      document.body.append(section);
    });
    provider.delayMs = 1500;
    await page.getByRole('button', { name: 'Меню', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Ответить в поле' }).click();
    const box = page.locator('#reply');
    await box.click();
    await page.getByRole('button', { name: 'Отправить и скрыть' }).click();
    await box.fill('My own answer');
    await expect(page.locator('.fa-toast')).toContainText('Черновик готов в FloatAI');
    await expect(box).toHaveValue('My own answer');
  } finally {
    provider.delayMs = previousDelay;
    await page.close();
  }
});

async function previewMixedReply(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', `
      <form id="mixed-task">
        <fieldset><legend>Which direction?</legend>
          <label><input type="radio" name="direction" id="north"> North</label>
          <label><input type="radio" name="direction" id="south"> South</label>
        </fieldset>
        <fieldset><legend>How soon?</legend>
          <label><input type="radio" name="time" id="today"> Today</label>
          <label><input type="radio" name="time" id="tomorrow"> Tomorrow</label>
        </fieldset>
        <fieldset><legend>Explain your choice</legend>
          <textarea id="explanation"></textarea>
        </fieldset>
        <button type="submit">Submit</button>
      </form>`);
    const form = document.querySelector<HTMLFormElement>('#mixed-task');
    form?.addEventListener('submit', (event) => {
      event.preventDefault();
      form.dataset.submitted = 'yes';
    });
  });
  await page.getByRole('button', { name: 'Меню', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Ответить в поле' }).click();
  await page.locator('#explanation').click();
}

test('one request selects each radio answer and fills the text box without submitting', async () => {
  const page = await openFloatAI();
  const previousAnswer = provider.answer;
  try {
    const before = provider.requests.length;
    await previewMixedReply(page);
    const preview = page.getByRole('textbox', { name: 'Текст для отправки' });
    await expect(preview).toHaveValue(/Группа 1: Which direction\?.*2\. South.*Группа 2: How soon\?.*1\. Today/s);
    expect(provider.requests).toHaveLength(before);
    provider.answer = '{"text":"Go south today.","choices":[2,1]}';
    await page.getByRole('button', { name: 'Отправить и скрыть' }).click();
    await expect(page.locator('.fa-window')).toHaveCount(0);
    await expect(page.locator('#explanation')).toHaveValue('Go south today.');
    await expect(page.locator('#south')).toBeChecked();
    await expect(page.locator('#today')).toBeChecked();
    await expect(page.locator('#north')).not.toBeChecked();
    await expect(page.locator('#mixed-task')).not.toHaveAttribute('data-submitted', 'yes');
    expect(provider.requests).toHaveLength(before + 1);
  } finally {
    provider.answer = previousAnswer;
    await page.close();
  }
});

test('an invalid option number leaves all mixed reply fields alone', async () => {
  const page = await openFloatAI();
  const previousAnswer = provider.answer;
  try {
    await previewMixedReply(page);
    provider.answer = '{"text":"Draft","choices":[2,9]}';
    await page.getByRole('button', { name: 'Отправить и скрыть' }).click();
    await expect(page.locator('.fa-toast')).toContainText('Проверьте ответ в FloatAI');
    await expect(page.locator('#explanation')).toHaveValue('');
    await expect(page.locator('#mixed-task input:checked')).toHaveCount(0);
  } finally {
    provider.answer = previousAnswer;
    await page.close();
  }
});

test('models can be loaded before saving and the selected ID is used for chat', async () => {
  const options = await context.newPage();
  try {
    await options.goto(`chrome-extension://${extensionId}/options.html`);
    const select = options.getByRole('combobox', { name: 'Модель', exact: true });
    await expect(select.locator('option')).toHaveText(['Ввести вручную', 'mock-model', 'mock-second']);
    expect(provider.requests.at(-1)).toMatchObject({ path: '/v1/models', headers: { authorization: `Bearer ${API_KEY}` } });
    expect(provider.requests.at(-1)?.headers.cookie).toBeUndefined();
    await expect(select).toHaveValue('mock-model');
    await options.getByRole('button', { name: 'Обновить список моделей' }).click();
    await expect(options.getByText('Моделей найдено: 2. Выберите модель и сохраните настройки.')).toBeVisible();
    await select.selectOption('mock-second');
    await options.getByRole('button', { name: 'Сохранить и разрешить доступ' }).click();
    await expect(options.getByText('Сохранено', { exact: true })).toBeVisible();

    const page = await openFloatAI();
    try {
      const draft = page.getByRole('textbox', { name: 'Вопрос' });
      await draft.fill('Use the selected model');
      await draft.press('Enter');
      await expect(page.locator('.fa-md')).toContainText('Ответ мок-провайдера');
      expect(provider.requests.at(-1)?.body.model).toBe('mock-second');
    } finally {
      await page.close();
    }
  } finally {
    await options.close();
  }
});

test('a provider without a list still allows manual model entry', async () => {
  const page = await context.newPage();
  try {
    await page.goto(`chrome-extension://${extensionId}/options.html`);
    await page.getByPlaceholder('https://api.openai.com/v1').fill(`${provider.origin}/missing`);
    const load = page.getByRole('button', { name: 'Загрузить список моделей' });
    await load.click();
    await expect(page.getByText('Введите ключ API, чтобы загрузить модели вашего аккаунта.')).toBeVisible();
    await expect(page.locator('input[type="password"]')).toBeFocused();
    await page.getByLabel('Ключ API', { exact: false }).first().fill(API_KEY);
    await load.click();
    await expect(page.getByText('Провайдер не выдаёт список моделей. Введите модель вручную.')).toBeVisible();
    await page.getByLabel('Идентификатор модели').fill('manual-model');
    await expect(page.getByRole('button', { name: 'Сохранить и разрешить доступ' })).toBeEnabled();
  } finally {
    await page.close();
  }
});

test('the OpenAI dropdown is usable before an API key is entered', async () => {
  const page = await context.newPage();
  try {
    await page.goto(`chrome-extension://${extensionId}/options.html`);
    await expect(page.getByRole('option', { name: 'mock-second' })).toBeAttached();
    const before = provider.requests.length;
    await page.getByPlaceholder('https://api.openai.com/v1').fill('https://api.openai.com/v1');
    const model = page.getByRole('combobox', { name: 'Модель', exact: true });
    await expect(model).toBeEnabled();
    await model.selectOption('gpt-4.1-mini');
    await expect(model).toHaveValue('gpt-4.1-mini');
    await page.getByRole('button', { name: 'Загрузить список моделей' }).click();
    await expect(page.locator('input[type="password"]')).toBeFocused();
    expect(provider.requests).toHaveLength(before);
  } finally {
    await page.close();
  }
});

async function selectQuestion(page: Page, labels: 'native' | 'aria' = 'native'): Promise<void> {
  if (page.url() !== provider.pageUrl) await page.goto(provider.pageUrl);
  await page.bringToFront();
  await page.evaluate((labelType) => {
    const choices = labelType === 'native'
      ? `<label><input name="city" type="radio" value="paris"> A. <strong>Paris</strong></label><br>
        <label><input name="city" type="radio" value="rome"> B. Rome</label>`
      : `<div><input name="city" type="radio" value="paris" aria-labelledby="paris"><span id="paris">A. <strong>Paris</strong></span></div>
        <div><input name="city" type="radio" value="rome" aria-labelledby="rome"><span id="rome">B. Rome</span></div>`;
    document.body.insertAdjacentHTML('beforeend', `
      <form id="selected-question">
        <p>Which city is the capital of France?</p>
        ${choices}
        <span hidden>HIDDEN OPTION</span>
      </form>
      <p id="outside-question">UNSELECTED TEXT</p>`);
    const form = document.querySelector<HTMLFormElement>('#selected-question')!;
    form.addEventListener('input', () => { form.dataset.input = 'yes'; });
    form.addEventListener('change', () => { form.dataset.change = 'yes'; });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      form.dataset.submitted = 'yes';
    });
    const range = document.createRange();
    range.selectNodeContents(form);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  }, labels);
}

async function invokeAnswerShortcut(url: string, includeTab = true): Promise<void> {
  // Chromium's extension shortcuts are browser UI. Run the same registered worker handler in the test build.
  await sw.evaluate(async ({ pageUrl, includeTab }) => {
    const tab = (await chrome.tabs.query({ active: true })).find((candidate) => candidate.url === pageUrl);
    if (!tab) throw new Error('Active question tab not found');
    const hooks = self as unknown as { __floataiTest: { onCommand(name: string, tab?: chrome.tabs.Tab): void } };
    hooks.__floataiTest.onCommand('highlight-answer', includeTab ? tab : undefined);
  }, { pageUrl: url, includeTab });
}

test('Chrome assigns the answer shortcut and FloatAI shows it in settings', async () => {
  const page = await context.newPage();
  try {
    const command = await sw.evaluate(async () => (await chrome.commands.getAll()).find(({ name }) => name === 'highlight-answer'));
    expect(command?.shortcut).toMatch(/\+Shift\+2$/);
    await page.goto(`chrome-extension://${extensionId}/options.html`);
    await expect(page.locator('kbd')).toHaveText(command!.shortcut!);
    await expect(page.getByRole('button', { name: 'Горячие клавиши Chrome' })).toBeVisible();
  } finally {
    await page.close();
  }
});

test('the answer shortcut sends only the selection and checks the radio button with the chat hidden', async () => {
  const page = await openFloatAI();
  const previousAnswer = provider.answer;
  try {
    await page.getByRole('button', { name: 'Свернуть', exact: true }).click();
    await selectQuestion(page);
    const overlays = page.locator('.fa-window, .fa-mini, .fa-selbtn, .fa-toast');
    await expect(overlays).toHaveCount(0);
    const before = provider.requests.length;
    provider.answer = '{"answer":"A. Paris"}';
    await invokeAnswerShortcut(page.url(), false);
    await expect(page.locator('input[value="paris"]')).toBeChecked();
    await expect(page.locator('input[value="rome"]')).not.toBeChecked();
    await expect(page.locator('#selected-question')).toHaveAttribute('data-input', 'yes');
    await expect(page.locator('#selected-question')).toHaveAttribute('data-change', 'yes');
    expect(await page.locator('#selected-question').getAttribute('data-submitted')).toBeNull();
    await expect(overlays).toHaveCount(0);
    expect(provider.requests).toHaveLength(before + 1);
    const input = provider.requests.at(-1)?.body.messages?.find((message) => message.role === 'user')?.content;
    expect(input).toContain('Which city is the capital of France?');
    expect(input).toContain('A. Paris');
    expect(input).toContain('B. Rome');
    expect(input).not.toMatch(/HIDDEN OPTION|UNSELECTED TEXT/);
  } finally {
    provider.answer = previousAnswer;
    await page.close();
  }
});

test('the menu action checks a radio with an external ARIA label', async () => {
  const page = await context.newPage();
  const previousAnswer = provider.answer;
  try {
    provider.answer = '{"answer":"B. Rome"}';
    await selectQuestion(page, 'aria');
    await toggleFloatWindow(page);
    await page.getByRole('button', { name: 'Меню', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Отметить вариант по выделению' }).click();
    await expect(page.locator('input[value="rome"]')).toBeChecked();
    await expect(page.locator('.fa-window, .fa-mini, .fa-selbtn, .fa-toast')).toHaveCount(0);
  } finally {
    provider.answer = previousAnswer;
    await page.close();
  }
});

test('a late shortcut result preserves a new selection', async () => {
  const page = await context.newPage();
  const previousAnswer = provider.answer;
  const previousDelay = provider.delayMs;
  try {
    await selectQuestion(page);
    const before = provider.requests.length;
    provider.answer = '{"answer":"A. Paris"}';
    provider.delayMs = 800;
    await invokeAnswerShortcut(page.url());
    await expect.poll(() => provider.requests.length).toBe(before + 1);
    await page.evaluate(() => document.getSelection()?.selectAllChildren(document.querySelector('#outside-question')!));
    await expect.poll(() => sw.evaluate(async (url) => {
      const tab = (await chrome.tabs.query({ active: true })).find((candidate) => candidate.url === url);
      return chrome.action.getTitle({ tabId: tab?.id });
    }, page.url())).toContain('Выделение изменилось');
    await expect(page.locator('.fa-window, .fa-mini, .fa-selbtn, .fa-toast')).toHaveCount(0);
    await expect(page.locator('input[name="city"]:checked')).toHaveCount(0);
    expect(await page.evaluate(() => document.getSelection()?.toString())).toBe('UNSELECTED TEXT');
  } finally {
    provider.answer = previousAnswer;
    provider.delayMs = previousDelay;
    await page.close();
  }
});

async function selectImageQuestion(page: Page): Promise<void> {
  await page.goto(provider.pageUrl);
  await page.bringToFront();
  await page.evaluate(async () => {
    document.body.insertAdjacentHTML('beforeend', `
      <form id="image-question">
        <p>Which square is blue?</p>
        <label><input name="color" type="radio" value="red"> a. <img src="/fixture-red.svg" alt=""></label><br>
        <input name="color" type="radio" value="blue" aria-labelledby="blue-option">
        <span id="blue-option">b. <img id="blue-image" src="/fixture-blue.svg" alt=""></span>
        <div hidden><img src="/fixture-green.svg" alt=""></div>
        <img src="/fixture-green.svg" width="0" height="0" alt="">
      </form>
      <img src="/fixture-yellow.svg" alt="">`);
    await Promise.all(Array.from(document.images, (image) => image.decode()));
    document.getSelection()?.selectAllChildren(document.querySelector('#image-question')!);
  });
}

test('the shortcut sends selected images in order and checks an image-only answer', async () => {
  const page = await context.newPage();
  const previousAnswer = provider.answer;
  try {
    await selectImageQuestion(page);
    provider.answer = '{"answer":"[Изображение 2]"}';
    const before = provider.requests.length;
    await invokeAnswerShortcut(page.url());
    await expect(page.locator('input[value="blue"]')).toBeChecked();
    await expect(page.locator('input[value="red"]')).not.toBeChecked();
    await expect(page.locator('.fa-window, .fa-mini, .fa-selbtn, .fa-toast')).toHaveCount(0);
    expect(provider.requests).toHaveLength(before + 1);
    const content = provider.requests.at(-1)?.body.messages?.find(({ role }) => role === 'user')?.content;
    expect(content).toEqual([
      { type: 'text', text: expect.stringContaining('a. [Изображение 1]') },
      { type: 'text', text: '[Изображение 1]' },
      { type: 'image_url', image_url: { url: expect.stringMatching(/^data:image\/webp;base64,/) } },
      { type: 'text', text: '[Изображение 2]' },
      { type: 'image_url', image_url: { url: expect.stringMatching(/^data:image\/webp;base64,/) } },
    ]);
    if (!Array.isArray(content)) throw new Error('Expected multimodal content');
    expect(content[0]).toMatchObject({ text: expect.stringContaining('b. [Изображение 2]') });
    expect(content[2]).not.toEqual(content[4]);
    expect(JSON.stringify(content)).not.toMatch(/fixture-|Изображение 3/);
  } finally {
    provider.answer = previousAnswer;
    await page.close();
  }
});

test('a selection containing only an image can start a chat and stay in follow-up context', async () => {
  const page = await context.newPage();
  try {
    await selectImageQuestion(page);
    await page.evaluate(() => {
      const range = document.createRange();
      range.selectNode(document.querySelector('#blue-image')!);
      const selection = document.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await toggleFloatWindow(page);
    await page.getByRole('button', { name: 'Спросить FloatAI', exact: true }).click();
    await expect(page.locator('.fa-md')).toContainText('Ответ мок-провайдера');
    await expect(page.locator('.fa-quote__meta')).toContainText('1 изобр.');
    const original = provider.requests.at(-1)?.body.messages?.find(({ role }) => role === 'user')?.content;
    expect(original).toEqual([
      { type: 'text', text: expect.stringContaining('[Изображение 1]') },
      { type: 'text', text: '[Изображение 1]' },
      { type: 'image_url', image_url: { url: expect.stringMatching(/^data:image\/webp;base64,/) } },
    ]);
    const before = provider.requests.length;
    await page.getByRole('textbox', { name: 'Вопрос' }).fill('What shape is it?');
    await page.getByRole('button', { name: 'Отправить', exact: true }).click();
    await expect.poll(() => provider.requests.length).toBe(before + 1);
    const followup = provider.requests.at(-1)?.body.messages?.filter(({ role }) => role === 'user');
    expect(followup).toHaveLength(2);
    if (!Array.isArray(original) || !Array.isArray(followup?.[0]?.content)) throw new Error('Expected multimodal content');
    expect(followup[0].content.slice(1)).toEqual(original.slice(1));
    expect(followup[1]?.content).toBe('What shape is it?');
  } finally {
    await page.close();
  }
});

/** Two Moodle questions in one attempt form, as Moodle renders them, with the quiz chrome around them. */
async function openMoodleQuiz(page: Page, url = provider.pageUrl): Promise<void> {
  await page.goto(url);
  await page.bringToFront();
  await page.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', `
      <nav id="mod_quiz_navblock">Quiz navigation <a href="#question-1">1</a> <a href="#question-2">2</a> Finish attempt</nav>
      <form id="responseform" action="#">
        <input type="hidden" name="attempt" value="ATTEMPT-4242">
        <div class="que shortanswer" id="question-1">
          <div class="info">
            <h3 class="no">Question <span class="qno">1</span></h3>
            <div class="state">Not yet answered</div><div class="grade">Marked out of 1.00</div>
          </div>
          <div class="content"><div class="formulation">
            <h4 class="accesshide">Question text</h4>
            <div class="qtext"><p>What is the capital of France? Write one word.</p></div>
            <div class="ablock"><label for="q1-answer">Answer:</label> <span class="answer"><input type="text" id="q1-answer" name="q1:1_answer"></span></div>
          </div></div>
        </div>
        <div class="que numerical" id="question-2">
          <div class="info">
            <h3 class="no">Question <span class="qno">2</span></h3>
            <div class="state">Not yet answered</div><div class="grade">Marked out of 1.00</div>
          </div>
          <div class="content"><div class="formulation">
            <div class="qtext"><p>Solve for x: 3x + 5 = 20.</p></div>
            <div class="ablock"><label for="q2-answer">Answer:</label> <input type="number" id="q2-answer" name="q2:1_answer"></div>
          </div></div>
          <div class="im-controls"><input type="submit" name="q2:1_-submit" value="Check"></div>
        </div>
        <div class="que multichoice" id="question-planet">
          <div class="info">
            <h3 class="no">Question <span class="qno">3</span></h3>
            <div class="state">Not yet answered</div><div class="grade">Marked out of 1.00</div>
          </div>
          <div class="content"><div class="formulation">
            <div class="qtext"><p>Which planet is known as the Red Planet?</p></div>
            <div class="ablock">
              <div class="prompt">Select one:</div>
              <div class="answer">
                <div class="r0">
                  <input type="radio" name="q3:1_answer" value="0" id="q3-mars" aria-labelledby="q3-mars-label">
                  <div id="q3-mars-label" data-region="answer-label"><span class="answernumber">a. </span><div>Mars</div></div>
                </div>
                <div class="r1">
                  <input type="radio" name="q3:1_answer" value="1" id="q3-venus" aria-labelledby="q3-venus-label">
                  <div id="q3-venus-label" data-region="answer-label"><span class="answernumber">b. </span><div>Venus</div></div>
                </div>
              </div>
              <div class="qtype_multichoice_clearchoice sr-only" aria-hidden="true">
                <input type="radio" name="q3:1_answer" value="-1" id="q3-clear" checked><a href="#">Clear my choice</a>
              </div>
            </div>
          </div></div>
        </div>
        <div class="submitbtns"><input type="submit" name="next" value="Finish attempt ..."></div>
      </form>`);
    const form = document.querySelector<HTMLFormElement>('#responseform')!;
    const events: string[] = [];
    for (const type of ['input', 'change']) {
      form.addEventListener(type, (event) => {
        events.push(`${type}:${(event.target as HTMLElement).id}`);
        form.dataset.events = events.join(' ');
      });
    }
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      form.dataset.submitted = 'yes';
    });
  });
}

async function selectContents(page: Page, selector: string): Promise<void> {
  await page.evaluate((target) => document.getSelection()?.selectAllChildren(document.querySelector(target)!), selector);
}

/** Selects a few words inside the first text node of `selector`. */
async function selectWords(page: Page, selector: string, words: string): Promise<void> {
  await page.evaluate(({ target, text }) => {
    const node = document.querySelector(target)!.firstChild as Text;
    const start = node.data.indexOf(text);
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, start + text.length);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  }, { target: selector, text: words });
  expect(await selectedText(page)).toBe(words);
}

const selectedText = (page: Page): Promise<string> => page.evaluate(() => document.getSelection()?.toString() ?? '');

function actionTitle(url: string): Promise<string> {
  return sw.evaluate(async (pageUrl) => {
    const tab = (await chrome.tabs.query({ active: true })).find((candidate) => candidate.url === pageUrl);
    return chrome.action.getTitle({ tabId: tab?.id });
  }, url);
}

function userContent(index: number): string | unknown[] | undefined {
  return provider.requests[index]?.body.messages?.find(({ role }) => role === 'user')?.content;
}

/** The page text between the quote markers of a request. */
function quotedText(content: unknown): string {
  const text = typeof content === 'string' ? content : Array.isArray(content) ? (content[0] as { text?: string })?.text ?? '' : '';
  return /<<<Q-(\w+)\n([\s\S]*)\nQ-\1>>>/.exec(text)?.[2] ?? '';
}

const pageOverlays = (page: Page) => page.locator('.fa-window, .fa-mini, .fa-selbtn, .fa-toast');

test('the answer shortcut fills each selected Moodle question in its own box', async () => {
  const page = await context.newPage();
  const previousAnswer = provider.answer;
  try {
    await openMoodleQuiz(page);
    const first = page.locator('#q1-answer');
    const second = page.locator('#q2-answer');
    const form = page.locator('#responseform');
    const before = provider.requests.length;

    await selectContents(page, '#question-1 .qtext');
    provider.answer = '{"answer":"Paris"}';
    await invokeAnswerShortcut(page.url());
    await expect(first).toHaveValue('Paris');
    await expect(form).toHaveAttribute('data-events', 'input:q1-answer change:q1-answer');
    await expect(second).toHaveValue('');
    await expect.poll(() => actionTitle(page.url())).toContain('Ответ вставлен в поле');
    expect(provider.requests).toHaveLength(before + 1);

    // The content script is already on the page for the second press.
    await selectContents(page, '#question-2 .qtext');
    provider.answer = '{"answer":"5"}';
    await invokeAnswerShortcut(page.url());
    await expect(second).toHaveValue('5');
    await expect(first).toHaveValue('Paris');
    await expect(form).toHaveAttribute('data-events', 'input:q1-answer change:q1-answer input:q2-answer change:q2-answer');
    expect(provider.requests).toHaveLength(before + 2);

    const [q1, q2] = [userContent(before), userContent(before + 1)];
    expect(quotedText(q1)).toBe('What is the capital of France? Write one word.');
    expect(quotedText(q2)).toBe('Solve for x: 3x + 5 = 20.');
    expect(q1).toContain('Верни только JSON-объект {"answer":"…"}');
    expect(q1).not.toContain('Поле принимает только число');
    expect(q2).toContain('Поле принимает только число');
    expect(JSON.stringify([q1, q2])).not.toMatch(/Quiz navigation|Question \d|Question text|Not yet answered|Marked out|Answer:|Check|Finish attempt|ATTEMPT-4242|Paris/);
    expect(await form.getAttribute('data-submitted')).toBeNull();
    await expect(pageOverlays(page)).toHaveCount(0);
  } finally {
    provider.answer = previousAnswer;
    await page.close();
  }
});

test('a late Moodle answer stays out of a box the user typed in', async () => {
  const page = await context.newPage();
  const previousAnswer = provider.answer;
  const previousDelay = provider.delayMs;
  try {
    await openMoodleQuiz(page);
    await selectContents(page, '#question-1 .qtext');
    const before = provider.requests.length;
    provider.answer = '{"answer":"Paris"}';
    provider.delayMs = 1500;
    await invokeAnswerShortcut(page.url());
    await expect.poll(() => provider.requests.length).toBe(before + 1);
    const box = page.locator('#q1-answer');
    await box.pressSequentially('L');
    await box.press('Backspace');
    await expect(box).toHaveValue('');
    await expect.poll(() => actionTitle(page.url()), { timeout: 8000 }).toContain('Поле изменено вручную');
    await expect(box).toHaveValue('');
    await expect(pageOverlays(page)).toHaveCount(0);
    expect(provider.requests).toHaveLength(before + 1);
    await toggleFloatWindow(page);
    await expect(page.locator('.fa-answer .fa-plain')).toContainText('Paris');
  } finally {
    provider.answer = previousAnswer;
    provider.delayMs = previousDelay;
    await page.close();
  }
});

test('a reply that says it has no answer is never written into a Moodle box, and the chat says why', async () => {
  const page = await context.newPage();
  const previousAnswer = provider.answer;
  try {
    await openMoodleQuiz(page);
    await selectContents(page, '#question-1 .qtext');
    provider.answer = '{"answer":null,"reason":"Missing data"}';
    await invokeAnswerShortcut(page.url());
    await expect.poll(() => actionTitle(page.url())).toContain('Модели не хватило данных');
    await expect(page.locator('#q1-answer')).toHaveValue('');
    await toggleFloatWindow(page);
    await expect(page.locator('.fa-warn-text')).toContainText('данных недостаточно для ответа: Missing data');
    await expect(page.locator('.fa-raw__text')).toHaveText('{"answer":null,"reason":"Missing data"}');
  } finally {
    provider.answer = previousAnswer;
    await page.close();
  }
});

test('the answer shortcut sends nothing when the Moodle target is unclear', async () => {
  const page = await context.newPage();
  try {
    await openMoodleQuiz(page);
    const before = provider.requests.length;
    await page.evaluate(() => {
      const range = document.createRange();
      range.setStart(document.querySelector('#question-1 .qtext p')!.firstChild!, 0);
      range.setEnd(document.querySelector('#question-2 .qtext p')!.firstChild!, 9);
      const selection = document.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await invokeAnswerShortcut(page.url());
    await expect.poll(() => actionTitle(page.url())).toContain('несколько вопросов');

    await page.evaluate(() => {
      document.querySelector('#responseform')?.insertAdjacentHTML('beforeend', `
        <div class="que shortanswer" id="question-3">
          <div class="qtext"><p>Name two primary colors.</p></div>
          <div class="ablock"><input type="text" id="q3-first"> <input type="text" id="q3-second"></div>
        </div>`);
    });
    await selectContents(page, '#question-3 .qtext');
    await invokeAnswerShortcut(page.url());
    await expect.poll(() => actionTitle(page.url())).toContain('несколько полей');

    await page.evaluate(() => {
      document.querySelector('#responseform')?.insertAdjacentHTML('beforeend', `
        <div class="que multichoice" id="question-groups">
          <div class="qtext"><p>Pick a color and a shape.</p></div>
          <div class="ablock">
            <label><input type="radio" name="q4:color"> Red</label> <label><input type="radio" name="q4:color"> Blue</label>
            <label><input type="radio" name="q4:shape"> Circle</label> <label><input type="radio" name="q4:shape"> Square</label>
          </div>
        </div>`);
    });
    await selectWords(page, '#question-groups .qtext p', 'color');
    await invokeAnswerShortcut(page.url());
    await expect.poll(() => actionTitle(page.url())).toContain('несколько групп');
    expect(await selectedText(page)).toBe('color');

    expect(provider.requests).toHaveLength(before);
    await expect(page.locator('#responseform input[type="radio"]:checked')).toHaveCount(1); // Moodle's hidden "Clear my choice"
    for (const id of ['#q1-answer', '#q2-answer', '#q3-first', '#q3-second']) await expect(page.locator(id)).toHaveValue('');
    expect(await page.locator('#responseform').getAttribute('data-events')).toBeNull();
    await expect(pageOverlays(page)).toHaveCount(0);
  } finally {
    await page.close();
  }
});

test('the answer shortcut sends the picture from a Moodle question', async () => {
  const page = await context.newPage();
  const previousAnswer = provider.answer;
  try {
    await page.goto(provider.pageUrl);
    await page.bringToFront();
    await page.evaluate(async () => {
      document.body.insertAdjacentHTML('beforeend', `
        <form id="responseform">
          <div class="que shortanswer" id="question-image">
            <div class="info">Question 1 <img src="/fixture-red.svg" alt=""></div>
            <div class="content"><div class="formulation">
              <div class="qtext">
                <p id="image-prompt">Which color is this square? Write one word.</p>
                <p><img src="/fixture-blue.svg" alt=""></p>
                <div hidden><img src="/fixture-green.svg" alt=""></div>
              </div>
              <div class="ablock"><label for="image-answer">Answer:</label> <input type="text" id="image-answer"></div>
            </div></div>
          </div>
          <div class="que shortanswer" id="question-broken">
            <div class="qtext"><p id="broken-prompt">What does this diagram show?</p><img src="/missing-diagram.png" width="40" height="40" alt="Diagram"></div>
            <div class="ablock"><input type="text" id="broken-answer"></div>
          </div>
          <div class="que multichoice" id="question-squares">
            <div class="info">Question 3</div>
            <div class="qtext"><p id="squares-prompt">Which square is blue?</p></div>
            <div class="ablock"><div class="answer">
              <div class="r0">
                <input type="radio" name="q5:1_answer" value="0" id="square-red" aria-labelledby="square-red-label">
                <div id="square-red-label"><span class="answernumber">a. </span><img src="/fixture-red.svg" alt=""></div>
              </div>
              <div class="r1">
                <input type="radio" name="q5:1_answer" value="1" id="square-blue" aria-labelledby="square-blue-label">
                <div id="square-blue-label"><span class="answernumber">b. </span><img src="/fixture-blue.svg" alt=""></div>
              </div>
            </div></div>
          </div>
        </form>
        <img src="/fixture-yellow.svg" alt="">`);
      await Promise.all(Array.from(document.images, (image) => image.decode().catch(() => undefined)));
    });
    // Only the text is selected: the picture still belongs to the question.
    await selectContents(page, '#image-prompt');
    provider.answer = '{"answer":"Blue"}';
    const before = provider.requests.length;
    await invokeAnswerShortcut(page.url());
    await expect(page.locator('#image-answer')).toHaveValue('Blue');
    expect(provider.requests).toHaveLength(before + 1);
    const content = userContent(before);
    expect(content).toEqual([
      { type: 'text', text: expect.stringContaining('Верни только JSON-объект {"answer":"…"}') },
      { type: 'text', text: '[Изображение 1]' },
      { type: 'image_url', image_url: { url: expect.stringMatching(/^data:image\/webp;base64,/) } },
    ]);
    expect(quotedText(content)).toMatch(/^Which color is this square\? Write one word\.\n+\[Изображение 1\]$/);
    expect(JSON.stringify(content)).not.toMatch(/fixture-|Изображение 2|Question 1/);

    await selectContents(page, '#broken-prompt');
    await invokeAnswerShortcut(page.url());
    await expect.poll(() => actionTitle(page.url())).toContain('Изображение 1');
    expect(provider.requests).toHaveLength(before + 1);
    await expect(page.locator('#broken-answer')).toHaveValue('');
    await expect(pageOverlays(page)).toHaveCount(0);

    // Picture options: each image stays tied to its own radio button.
    await selectWords(page, '#squares-prompt', 'blue');
    provider.answer = '{"answer":"[Изображение 2]"}';
    await invokeAnswerShortcut(page.url());
    await expect(page.locator('#square-blue')).toBeChecked();
    await expect(page.locator('#square-red')).not.toBeChecked();
    expect(provider.requests).toHaveLength(before + 2);
    const choice = userContent(before + 1);
    expect(choice).toEqual([
      { type: 'text', text: expect.stringContaining('номером выбранного варианта') },
      { type: 'text', text: '[Изображение 1]' },
      { type: 'image_url', image_url: { url: expect.stringMatching(/^data:image\/webp;base64,/) } },
      { type: 'text', text: '[Изображение 2]' },
      { type: 'image_url', image_url: { url: expect.stringMatching(/^data:image\/webp;base64,/) } },
    ]);
    if (!Array.isArray(choice)) throw new Error('Expected multimodal content');
    expect(choice[2]).not.toEqual(choice[4]);
    expect(quotedText(choice)).toBe('Which square is blue?\n\nВарианты ответа:\nВариант 1: a. [Изображение 1]\nВариант 2: b. [Изображение 2]');
    await expect(pageOverlays(page)).toHaveCount(0);
  } finally {
    provider.answer = previousAnswer;
    await page.close();
  }
});

test('a field reply on Moodle previews only the chosen question', async () => {
  const page = await context.newPage();
  const previousAnswer = provider.answer;
  try {
    await openMoodleQuiz(page);
    await toggleFloatWindow(page);
    await expect(page.locator('.fa-window')).toBeVisible();
    const before = provider.requests.length;
    await page.getByRole('button', { name: 'Меню', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Ответить в поле' }).click();
    await page.locator('#q2-answer').click();
    await expect(page.getByRole('textbox', { name: 'Текст для отправки' })).toHaveValue('Solve for x: 3x + 5 = 20.');
    await expect(page.getByRole('region', { name: 'Черновик для поля' })).toContainText('Отправится только текущий вопрос Moodle.');
    expect(provider.requests).toHaveLength(before);
    provider.answer = '{"answer":"5"}';
    await page.getByRole('button', { name: 'Отправить и скрыть' }).click();
    await expect(page.locator('.fa-window')).toHaveCount(0);
    await expect(page.locator('#q2-answer')).toHaveValue('5');
    await expect(page.locator('#q1-answer')).toHaveValue('');
    expect(provider.requests).toHaveLength(before + 1);
    expect(quotedText(userContent(before))).toBe('Solve for x: 3x + 5 = 20.');
    expect(await page.locator('#responseform').getAttribute('data-submitted')).toBeNull();
  } finally {
    provider.answer = previousAnswer;
    await page.close();
  }
});

test('a few selected words check the Moodle radio after the selection is gone', async () => {
  const page = await context.newPage();
  const previousAnswer = provider.answer;
  const previousDelay = provider.delayMs;
  try {
    await openMoodleQuiz(page);
    const mars = page.locator('#q3-mars');
    const venus = page.locator('#q3-venus');
    await expect(mars).not.toBeChecked();
    await expect(venus).not.toBeChecked();
    await selectWords(page, '#question-planet .qtext p', 'Red Planet');
    const before = provider.requests.length;
    provider.answer = '{"answer":1}';
    provider.delayMs = 1500;
    await invokeAnswerShortcut(page.url());
    await expect.poll(() => provider.requests.length).toBe(before + 1);

    // The request is waiting: the selection is already cleared and nothing is checked yet.
    expect(await page.evaluate(() => document.getSelection()?.rangeCount)).toBe(0);
    await expect(mars).not.toBeChecked();
    await expect(venus).not.toBeChecked();
    await expect(pageOverlays(page)).toHaveCount(0);
    // A selection made while waiting belongs to the user.
    await selectContents(page, '#p1');

    await expect(mars).toBeChecked();
    await expect(venus).not.toBeChecked();
    await expect(page.locator('#q3-clear')).not.toBeChecked();
    await expect.poll(() => actionTitle(page.url())).toContain('Вариант отмечен на странице');
    expect(await selectedText(page)).toBe('Первый абзац о квантовой запутанности частиц.');
    await expect(page.locator('#responseform')).toHaveAttribute('data-events', 'input:q3-mars change:q3-mars');
    expect(await page.locator('#responseform').getAttribute('data-submitted')).toBeNull();
    await expect(pageOverlays(page)).toHaveCount(0);

    expect(provider.requests).toHaveLength(before + 1);
    const content = userContent(before);
    expect(content).toContain('номером выбранного варианта');
    expect(quotedText(content)).toBe('Which planet is known as the Red Planet?\n\nВарианты ответа:\nВариант 1: a. Mars\nВариант 2: b. Venus');
    expect(content).not.toMatch(/Solve for x|capital of France|Question \d|Not yet answered|Select one|Clear my choice|ATTEMPT-4242/);
  } finally {
    provider.answer = previousAnswer;
    provider.delayMs = previousDelay;
    await page.close();
  }
});

test('a reply without a usable option checks nothing, says why in the chat, and shows the raw reply', async () => {
  const page = await context.newPage();
  const previousAnswer = provider.answer;
  try {
    await openMoodleQuiz(page);
    const radios = page.locator('#question-planet input[type="radio"]:not(#q3-clear)');
    const cases = [
      { answer: '{"answer":null,"reason":"The course defines the planet groups"}', title: 'Модели не хватило данных',
        chat: 'Модель сообщила, что данных недостаточно для ответа: The course defines the planet groups' },
      { answer: 'I think it is Mars, so {"answer":1}', title: 'Ответ модели не в нужном формате', chat: 'Ответ модели не в нужном формате' },
      { answer: '{"answer":7}', title: 'Модель указала несуществующий вариант', chat: '(номер 7, а вариантов 2)' },
    ];
    for (const { answer, title, chat } of cases) {
      const before = provider.requests.length;
      provider.answer = answer;
      await selectWords(page, '#question-planet .qtext p', 'Red Planet');
      await invokeAnswerShortcut(page.url());
      await expect.poll(() => actionTitle(page.url())).toContain(title);
      await expect(radios.and(page.locator(':checked'))).toHaveCount(0);
      expect(provider.requests).toHaveLength(before + 1);

      await toggleFloatWindow(page);
      const reply = page.locator('.fa-answer').last();
      await expect(reply).toContainText(chat);
      await expect(reply).not.toContainText('Модель не указала вариант');
      await reply.locator('summary', { hasText: 'Исходный ответ модели' }).click();
      // The raw reply is plain text, exactly as the provider sent it.
      await expect(reply.locator('.fa-raw__text')).toHaveText(answer);
      await expect(reply.getByRole('button', { name: 'Повторить запрос' })).toBeVisible();
      await toggleFloatWindow(page);
      await expect(page.locator('.fa-window')).toHaveCount(0);
    }
    // No hidden retries: three replies, three requests.
    await page.waitForTimeout(800);
    const dom = await page.evaluate(() => document.documentElement.outerHTML);
    expect(dom).not.toContain(API_KEY);
  } finally {
    provider.answer = previousAnswer;
    await page.close();
  }
});

test('a Moodle multiple-answer question selects all proposed checkboxes', async () => {
  const page = await context.newPage();
  const previousAnswer = provider.answer;
  const previousDelay = provider.delayMs;
  try {
    await openMoodleQuiz(page);
    await page.evaluate(() => {
      document.querySelector('#responseform')!.insertAdjacentHTML('beforeend', `
        <div class="que multichoice" id="question-primes">
          <div class="qtext"><p>Which numbers are prime?</p></div>
          <div class="answer">
            <div><input type="checkbox" id="prime-2" name="q4:1_choice0" aria-labelledby="label-2"><div id="label-2">a. 2</div></div>
            <div><input type="checkbox" id="prime-4" name="q4:1_choice1" aria-labelledby="label-4"><div id="label-4">b. 4</div></div>
            <div><input type="checkbox" id="prime-5" name="q4:1_choice2" aria-labelledby="label-5"><div id="label-5">c. 5</div></div>
          </div>
        </div>`);
    });
    provider.answer = '{"answers":[1,3]}';
    provider.delayMs = 800;
    await selectWords(page, '#question-primes .qtext p', 'numbers');
    const before = provider.requests.length;
    await invokeAnswerShortcut(page.url());
    await expect.poll(() => provider.requests.length).toBe(before + 1);
    expect(await page.evaluate(() => document.getSelection()?.rangeCount)).toBe(0);
    await expect(page.locator('#prime-2')).toBeChecked();
    await expect(page.locator('#prime-4')).not.toBeChecked();
    await expect(page.locator('#prime-5')).toBeChecked();
    await expect(page.locator('#responseform')).toHaveAttribute('data-events', 'input:prime-2 change:prime-2 input:prime-5 change:prime-5');
    expect(quotedText(userContent(before))).toContain('Вариант 3: c. 5');
    expect(await page.locator('#responseform').getAttribute('data-submitted')).toBeNull();
  } finally {
    provider.answer = previousAnswer;
    provider.delayMs = previousDelay;
    await page.close();
  }
});

test('a few selected words fill the Moodle box after the selection is gone', async () => {
  const page = await context.newPage();
  const previousAnswer = provider.answer;
  const previousDelay = provider.delayMs;
  try {
    await openMoodleQuiz(page);
    const box = page.locator('#q1-answer');
    await selectWords(page, '#question-1 .qtext p', 'capital of France');
    const before = provider.requests.length;
    provider.answer = '{"answer":"Paris"}';
    provider.delayMs = 1500;
    await invokeAnswerShortcut(page.url());
    await expect.poll(() => provider.requests.length).toBe(before + 1);

    expect(await page.evaluate(() => document.getSelection()?.rangeCount)).toBe(0);
    await expect(box).toHaveValue('');
    await expect(pageOverlays(page)).toHaveCount(0);

    await expect(box).toHaveValue('Paris');
    await expect(page.locator('#responseform')).toHaveAttribute('data-events', 'input:q1-answer change:q1-answer');
    await expect(page.locator('#q2-answer')).toHaveValue('');
    await expect(page.locator('#responseform input[type="radio"]:checked')).toHaveCount(1); // Moodle's hidden "Clear my choice"
    expect(quotedText(userContent(before))).toBe('What is the capital of France? Write one word.');
    expect(await page.locator('#responseform').getAttribute('data-submitted')).toBeNull();
    await expect(pageOverlays(page)).toHaveCount(0);
  } finally {
    provider.answer = previousAnswer;
    provider.delayMs = previousDelay;
    await page.close();
  }
});

test('a late choice reply skips a question the user answered or the page replaced', async () => {
  const page = await context.newPage();
  const previousAnswer = provider.answer;
  const previousDelay = provider.delayMs;
  try {
    provider.answer = '{"answer":1}';
    provider.delayMs = 1200;

    await openMoodleQuiz(page);
    let before = provider.requests.length;
    await selectWords(page, '#question-planet .qtext p', 'Red Planet');
    await invokeAnswerShortcut(page.url());
    await expect.poll(() => provider.requests.length).toBe(before + 1);
    await page.locator('#q3-venus').check();
    await expect.poll(() => actionTitle(page.url()), { timeout: 8000 }).toContain('Ответ изменён вручную');
    await expect(page.locator('#q3-venus')).toBeChecked();
    await expect(page.locator('#q3-mars')).not.toBeChecked();

    await openMoodleQuiz(page);
    before = provider.requests.length;
    await selectWords(page, '#question-planet .qtext p', 'Red Planet');
    await invokeAnswerShortcut(page.url());
    await expect.poll(() => provider.requests.length).toBe(before + 1);
    await page.evaluate(() => {
      // Moodle re-renders a question by swapping its markup.
      const question = document.querySelector('#question-planet')!;
      question.replaceWith(question.cloneNode(true));
    });
    await expect.poll(() => actionTitle(page.url()), { timeout: 8000 }).toContain('Вопрос на странице изменился');
    await expect(page.locator('#q3-mars')).not.toBeChecked();
    await expect(page.locator('#q3-venus')).not.toBeChecked();
    await expect(pageOverlays(page)).toHaveCount(0);
  } finally {
    provider.answer = previousAnswer;
    provider.delayMs = previousDelay;
    await page.close();
  }
});

// ——— Click mode ———

/** Longer than the wait click mode keeps for a possible double click. */
const CLICK_SETTLE_WAIT = 900;

async function savedAnswerTrigger(): Promise<string | undefined> {
  return sw.evaluate(async () => ((await chrome.storage.local.get('settings')).settings as { answerTrigger?: string } | undefined)?.answerTrigger);
}

/** Chat requests only: the settings page also asks the mock for its model list. */
const chatRequests = () => provider.requests.filter(({ path }) => path === '/v1/chat/completions');

/**
 * Saves the answer mode with the settings page message, so open windows get it at once.
 * Sent from a small extension page, because the settings page itself loads the model list.
 */
async function saveAnswerTrigger(trigger: 'selection' | 'click'): Promise<void> {
  const options = await context.newPage();
  try {
    await options.goto(`chrome-extension://${extensionId}/explain.html`);
    const result = await options.evaluate(
      (answerTrigger) => chrome.runtime.sendMessage({ type: 'OPT_SAVE_SETTINGS', settings: { answerTrigger } }),
      trigger,
    );
    expect(result).toMatchObject({ ok: true, view: { settings: { answerTrigger: trigger } } });
  } finally {
    await options.close();
  }
}

/** Loads FloatAI as the toolbar icon does, waits for the worker state, then hides the chat. */
async function loadFloatAIHidden(page: Page): Promise<void> {
  await page.bringToFront();
  await toggleFloatWindow(page);
  await expect(page.locator('.fa-hint')).toContainText('Выделите текст');
  await toggleFloatWindow(page);
  await expect(pageOverlays(page)).toHaveCount(0);
}

const conditionText = (page: Page, question: string) => page.locator(`#${question} .qtext p`).first();

async function resetActionTitle(url: string): Promise<void> {
  await sw.evaluate(async (pageUrl) => {
    const tab = (await chrome.tabs.query({ active: true })).find((candidate) => candidate.url === pageUrl);
    await chrome.action.setTitle({ tabId: tab?.id, title: 'FloatAI' });
  }, url);
}

async function addPrimesQuestion(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.querySelector('#responseform')!.insertAdjacentHTML('beforeend', `
      <div class="que multichoice" id="question-primes">
        <div class="qtext"><p>Which numbers are prime?</p></div>
        <div class="answer">
          <div><input type="checkbox" id="prime-2" name="q4:1_choice0" aria-labelledby="label-2"><div id="label-2">a. 2</div></div>
          <div><input type="checkbox" id="prime-4" name="q4:1_choice1" aria-labelledby="label-4"><div id="label-4">b. 4</div></div>
          <div><input type="checkbox" id="prime-5" name="q4:1_choice2" aria-labelledby="label-5"><div id="label-5">c. 5</div></div>
        </div>
      </div>`);
  });
}

test('the settings page switches the answer mode and an open quiz follows it', async () => {
  const page = await context.newPage();
  const options = await context.newPage();
  const previousAnswer = provider.answer;
  try {
    expect(await savedAnswerTrigger()).not.toBe('click');
    await openMoodleQuiz(page);
    await loadFloatAIHidden(page);
    const before = chatRequests().length;
    // Selection mode leaves clicks on the page alone.
    await conditionText(page, 'question-1').click();
    await page.waitForTimeout(CLICK_SETTLE_WAIT);
    expect(chatRequests()).toHaveLength(before);

    await options.goto(`chrome-extension://${extensionId}/options.html`);
    const bySelection = options.getByRole('radio', { name: /^По выделению/ });
    const byClick = options.getByRole('radio', { name: /^По клику/ });
    await expect(options.getByRole('group', { name: 'Режим ответа на вопрос' })).toBeVisible();
    await expect(bySelection).toBeChecked();
    await expect(byClick).not.toBeChecked();
    await byClick.check();
    await options.getByRole('button', { name: 'Сохранить', exact: true }).click();
    await expect(options.getByText('Настройки сохранены')).toBeVisible();
    expect(await savedAnswerTrigger()).toBe('click');

    // The open quiz gets the new mode without a reload.
    await page.bringToFront();
    provider.answer = '{"answer":"Paris"}';
    await conditionText(page, 'question-1').click();
    await expect(page.locator('#q1-answer')).toHaveValue('Paris');
    await expect.poll(() => actionTitle(page.url())).toContain('Ответ вставлен в поле');
    expect(chatRequests()).toHaveLength(before + 1);
    const content = chatRequests().at(-1)?.body.messages?.find(({ role }) => role === 'user')?.content;
    expect(quotedText(content)).toBe('What is the capital of France? Write one word.');

    await options.bringToFront();
    await options.reload();
    await expect(byClick).toBeChecked();
    await bySelection.check();
    await options.getByRole('button', { name: 'Сохранить', exact: true }).click();
    await expect(options.getByText('Настройки сохранены')).toBeVisible();
    expect(await savedAnswerTrigger()).toBe('selection');

    await page.bringToFront();
    await conditionText(page, 'question-2').click();
    await page.waitForTimeout(CLICK_SETTLE_WAIT);
    expect(chatRequests()).toHaveLength(before + 1);
    await expect(page.locator('#q2-answer')).toHaveValue('');
  } finally {
    provider.answer = previousAnswer;
    await saveAnswerTrigger('selection');
    await options.close();
    await page.close();
  }
});

test('a click on a question text answers that question: box, radio, checkboxes and pictures', async () => {
  const page = await context.newPage();
  const previousAnswer = provider.answer;
  try {
    await saveAnswerTrigger('click');
    await openMoodleQuiz(page);
    await addPrimesQuestion(page);
    await page.evaluate(async () => {
      document.querySelector('#responseform')!.insertAdjacentHTML('beforeend', `
        <div class="que multichoice" id="question-squares">
          <div class="info">Question 5 <img src="/fixture-yellow.svg" alt=""></div>
          <div class="qtext"><p id="squares-prompt">Which square is blue?</p></div>
          <div class="ablock"><div class="answer">
            <div class="r0">
              <input type="radio" name="q5:1_answer" value="0" id="square-red" aria-labelledby="square-red-label">
              <div id="square-red-label"><span class="answernumber">a. </span><img src="/fixture-red.svg" alt=""></div>
            </div>
            <div class="r1">
              <input type="radio" name="q5:1_answer" value="1" id="square-blue" aria-labelledby="square-blue-label">
              <div id="square-blue-label"><span class="answernumber">b. </span><img src="/fixture-blue.svg" alt=""></div>
            </div>
          </div></div>
        </div>`);
      await Promise.all(Array.from(document.images, (image) => image.decode().catch(() => undefined)));
    });
    await loadFloatAIHidden(page);
    const form = page.locator('#responseform');
    const before = provider.requests.length;

    provider.answer = '{"answer":"5"}';
    await conditionText(page, 'question-2').click();
    await expect(page.locator('#q2-answer')).toHaveValue('5');
    await expect.poll(() => actionTitle(page.url())).toContain('Ответ вставлен в поле');

    provider.answer = '{"answer":1}';
    await conditionText(page, 'question-planet').click();
    await expect(page.locator('#q3-mars')).toBeChecked();
    await expect(page.locator('#q3-venus')).not.toBeChecked();
    await expect.poll(() => actionTitle(page.url())).toContain('Вариант отмечен на странице');

    provider.answer = '{"answers":[1,3]}';
    await conditionText(page, 'question-primes').click();
    await expect(page.locator('#prime-2')).toBeChecked();
    await expect(page.locator('#prime-5')).toBeChecked();
    await expect(page.locator('#prime-4')).not.toBeChecked();

    provider.answer = '{"answer":"[Изображение 2]"}';
    await conditionText(page, 'question-squares').click();
    await expect(page.locator('#square-blue')).toBeChecked();
    await expect(page.locator('#square-red')).not.toBeChecked();

    provider.answer = '{"answer":"Paris"}';
    await conditionText(page, 'question-1').click();
    await expect(page.locator('#q1-answer')).toHaveValue('Paris');

    expect(provider.requests).toHaveLength(before + 5);
    expect(quotedText(userContent(before))).toBe('Solve for x: 3x + 5 = 20.');
    expect(userContent(before)).toContain('Поле принимает только число');
    expect(quotedText(userContent(before + 1))).toBe('Which planet is known as the Red Planet?\n\nВарианты ответа:\nВариант 1: a. Mars\nВариант 2: b. Venus');
    expect(quotedText(userContent(before + 2))).toContain('Вариант 3: c. 5');
    const squares = userContent(before + 3);
    expect(squares).toEqual([
      { type: 'text', text: expect.stringContaining('номером выбранного варианта') },
      { type: 'text', text: '[Изображение 1]' },
      { type: 'image_url', image_url: { url: expect.stringMatching(/^data:image\/webp;base64,/) } },
      { type: 'text', text: '[Изображение 2]' },
      { type: 'image_url', image_url: { url: expect.stringMatching(/^data:image\/webp;base64,/) } },
    ]);
    expect(quotedText(squares)).toBe('Which square is blue?\n\nВарианты ответа:\nВариант 1: a. [Изображение 1]\nВариант 2: b. [Изображение 2]');
    expect(quotedText(userContent(before + 4))).toBe('What is the capital of France? Write one word.');
    expect(JSON.stringify(provider.requests.slice(before).map(({ body }) => body.messages)))
      .not.toMatch(/Quiz navigation|Question \d|Not yet answered|Marked out|Select one|Clear my choice|ATTEMPT-4242|fixture-/);
    await expect(form).toHaveAttribute('data-events', [
      'input:q2-answer change:q2-answer', 'input:q3-mars change:q3-mars', 'input:prime-2 change:prime-2 input:prime-5 change:prime-5',
      'input:square-blue change:square-blue', 'input:q1-answer change:q1-answer',
    ].join(' '));
    expect(await form.getAttribute('data-submitted')).toBeNull();
    await expect(pageOverlays(page)).toHaveCount(0);
  } finally {
    provider.answer = previousAnswer;
    await saveAnswerTrigger('selection');
    await page.close();
  }
});

test('in click mode links, buttons, choices, fields, double clicks and drags keep their own action', async () => {
  const page = await context.newPage();
  const previousAnswer = provider.answer;
  try {
    await saveAnswerTrigger('click');
    await openMoodleQuiz(page);
    await page.evaluate(() => {
      document.querySelector('#question-2 .qtext')!.insertAdjacentHTML('beforeend', `
        <p id="extras">See <a id="q-link" href="#hint">the hint</a>, <button type="button" id="q-button">Show more</button>
          <span role="button" id="q-widget">Expand</span> <span id="q-script" style="cursor: pointer">Zoom</span></p>`);
      for (const id of ['q-button', 'q-widget', 'q-script']) {
        document.getElementById(id)!.addEventListener('click', (event) => { (event.currentTarget as HTMLElement).dataset.clicked = 'yes'; });
      }
    });
    await loadFloatAIHidden(page);
    await resetActionTitle(page.url());
    const before = provider.requests.length;

    await page.locator('#q-link').click();
    await expect(page).toHaveURL(/#hint$/);
    for (const id of ['#q-button', '#q-widget', '#q-script']) {
      await page.locator(id).click();
      await expect(page.locator(id)).toHaveAttribute('data-clicked', 'yes');
    }
    await page.locator('#q1-answer').click();
    await expect(page.locator('#q1-answer')).toBeFocused();
    await page.locator('#q3-venus').click();
    await expect(page.locator('#q3-venus')).toBeChecked();
    await page.locator('#question-1 .info .state').click();
    await page.locator('#mod_quiz_navblock a').first().click();
    await page.locator('#p1').click();

    // A double click selects a word, a drag selects text, and the next click only clears that selection.
    await conditionText(page, 'question-2').dblclick();
    expect(await selectedText(page)).not.toBe('');
    const box = (await conditionText(page, 'question-2').boundingBox())!;
    await page.mouse.move(box.x + 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 60, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
    expect(await selectedText(page)).not.toBe('');
    await conditionText(page, 'question-2').click();
    expect(await selectedText(page)).toBe('');

    // Clicks inside the FloatAI window are its own.
    await toggleFloatWindow(page);
    await page.locator('.fa-title').click();
    await toggleFloatWindow(page);

    await page.waitForTimeout(CLICK_SETTLE_WAIT);
    expect(provider.requests).toHaveLength(before);
    expect(await actionTitle(page.url())).toBe('FloatAI');
    await expect(page.locator('#q2-answer')).toHaveValue('');

    // A plain click on the same text still answers.
    provider.answer = '{"answer":"5"}';
    await conditionText(page, 'question-2').click();
    await expect(page.locator('#q2-answer')).toHaveValue('5');
    expect(provider.requests).toHaveLength(before + 1);
    expect(await page.locator('#responseform').getAttribute('data-submitted')).toBeNull();
  } finally {
    provider.answer = previousAnswer;
    await saveAnswerTrigger('selection');
    await page.close();
  }
});

test('in click mode repeated clicks wait for the reply, and a changed answer or question is left alone', async () => {
  const page = await context.newPage();
  const previousAnswer = provider.answer;
  const previousDelay = provider.delayMs;
  try {
    await saveAnswerTrigger('click');
    await openMoodleQuiz(page);
    await loadFloatAIHidden(page);
    let before = provider.requests.length;

    // One request, however often the user clicks while it runs.
    provider.answer = '{"answer":"Paris"}';
    provider.delayMs = 3000;
    await conditionText(page, 'question-1').click();
    await expect.poll(() => provider.requests.length).toBe(before + 1);
    await conditionText(page, 'question-1').click();
    await page.waitForTimeout(600);
    await conditionText(page, 'question-2').click();
    await expect.poll(() => actionTitle(page.url())).toContain('Дождитесь текущего ответа');
    await expect(page.locator('#q1-answer')).toHaveValue('Paris', { timeout: 8000 });
    await expect(page.locator('#q2-answer')).toHaveValue('');
    expect(provider.requests).toHaveLength(before + 1);

    // Typing in the box while waiting wins, even if the text is erased.
    provider.answer = '{"answer":"5"}';
    provider.delayMs = 1500;
    before = provider.requests.length;
    await conditionText(page, 'question-2').click();
    await expect.poll(() => provider.requests.length).toBe(before + 1);
    const number = page.locator('#q2-answer');
    await number.pressSequentially('7');
    await number.press('Backspace');
    await expect.poll(() => actionTitle(page.url()), { timeout: 8000 }).toContain('Поле изменено вручную');
    await expect(number).toHaveValue('');

    // A choice the user picks while waiting wins.
    provider.answer = '{"answer":1}';
    before = provider.requests.length;
    await conditionText(page, 'question-planet').click();
    await expect.poll(() => provider.requests.length).toBe(before + 1);
    await page.locator('#q3-venus').check();
    await expect.poll(() => actionTitle(page.url()), { timeout: 8000 }).toContain('Ответ изменён вручную');
    await expect(page.locator('#q3-venus')).toBeChecked();
    await expect(page.locator('#q3-mars')).not.toBeChecked();

    // A question Moodle re-renders while waiting is left alone, and the reply stays in the chat.
    await openMoodleQuiz(page);
    await loadFloatAIHidden(page);
    before = provider.requests.length;
    await conditionText(page, 'question-planet').click();
    await expect.poll(() => provider.requests.length).toBe(before + 1);
    await page.evaluate(() => {
      const question = document.querySelector('#question-planet')!;
      question.replaceWith(question.cloneNode(true));
    });
    await expect.poll(() => actionTitle(page.url()), { timeout: 8000 }).toContain('Вопрос на странице изменился');
    await expect(page.locator('#q3-mars')).not.toBeChecked();
    await expect(page.locator('#q3-venus')).not.toBeChecked();
    expect(await page.locator('#responseform').getAttribute('data-submitted')).toBeNull();
    await toggleFloatWindow(page);
    // A chosen option is shown as plain text, not as Markdown.
    await expect(page.locator('.fa-answer .fa-plain').last()).toHaveText('Вариант 1: a. Mars');
  } finally {
    provider.answer = previousAnswer;
    provider.delayMs = previousDelay;
    await saveAnswerTrigger('selection');
    await page.close();
  }
});

test('in click mode an unclear question is reported and nothing is sent', async () => {
  const page = await context.newPage();
  try {
    await saveAnswerTrigger('click');
    await openMoodleQuiz(page);
    await page.evaluate(() => {
      document.querySelector('#responseform')!.insertAdjacentHTML('beforeend', `
        <div class="que shortanswer" id="question-boxes">
          <div class="qtext"><p>Name two primary colors.</p></div>
          <div class="ablock"><input type="text" id="first-color"> <input type="text" id="second-color"></div>
        </div>
        <div class="que multichoice" id="question-groups">
          <div class="qtext"><p>Pick a color and a shape.</p></div>
          <div class="ablock">
            <label><input type="radio" name="q6:color"> Red</label> <label><input type="radio" name="q6:color"> Blue</label>
            <label><input type="radio" name="q6:shape"> Circle</label> <label><input type="radio" name="q6:shape"> Square</label>
          </div>
        </div>
        <div class="que match" id="question-menu">
          <div class="qtext"><p>Match the capital.</p></div>
          <div class="ablock"><select id="capital-menu"><option>Paris</option><option>Rome</option></select></div>
        </div>
        <div class="que essay" id="question-parts">
          <div class="qtext"><p>Part one of the task.</p></div>
          <div class="qtext"><p>Part two of the task.</p></div>
          <div class="ablock"><input type="text" id="parts-answer"></div>
        </div>
        <div class="que multianswer" id="question-cloze">
          <div class="qtext"><p>The capital of France is <span class="subquestion"><input type="text" id="cloze-answer"></span>.</p></div>
        </div>
        <div class="que someplugin deferredfeedback" id="question-plugin">
          <div class="qtext"><p>Type the missing word.</p></div>
          <div class="ablock"><input type="text" id="plugin-answer"></div>
        </div>
        <div class="que description informationitem" id="question-description">
          <div class="qtext"><p>Read the following passage before the next questions.</p></div>
        </div>`);
      document.querySelector<HTMLInputElement>('#q3-mars')!.checked = true;
    });
    await loadFloatAIHidden(page);
    const before = provider.requests.length;
    const cases: Array<[string, string]> = [
      ['question-boxes', 'несколько полей'],
      ['question-groups', 'несколько групп'],
      ['question-menu', 'Не найдены строки вопроса на сопоставление'],
      ['question-parts', 'структура неоднозначна'],
      ['question-planet', 'Вариант уже выбран'],
      ['question-cloze', 'Не удалось прочитать все части Cloze'],
      ['question-plugin', 'FloatAI не знает этот тип вопроса Moodle («someplugin»)'],
      ['question-description', 'Это описание, а не вопрос'],
    ];
    for (const [question, reason] of cases) {
      await conditionText(page, question).click();
      await expect.poll(() => actionTitle(page.url())).toContain(reason);
    }
    expect(provider.requests).toHaveLength(before);
    for (const id of ['#first-color', '#second-color', '#parts-answer', '#cloze-answer', '#plugin-answer']) await expect(page.locator(id)).toHaveValue('');
    await expect(pageOverlays(page)).toHaveCount(0);
  } finally {
    await saveAnswerTrigger('selection');
    await page.close();
  }
});

test('a page that still holds click mode after it was turned off sends nothing', async () => {
  const page = await context.newPage();
  try {
    await saveAnswerTrigger('click');
    await openMoodleQuiz(page);
    await loadFloatAIHidden(page);
    // Saved without a broadcast, as when the page's port slept through the change.
    await sw.evaluate(async () => {
      const { settings } = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: { ...(settings as object), answerTrigger: 'selection' } });
    });
    const before = provider.requests.length;
    await conditionText(page, 'question-1').click();
    await expect.poll(() => actionTitle(page.url())).toContain('Режим «По клику» выключен');
    expect(provider.requests).toHaveLength(before);

    // The refusal brought the current mode, so the next click stays the page's own.
    await resetActionTitle(page.url());
    await conditionText(page, 'question-2').click();
    await page.waitForTimeout(CLICK_SETTLE_WAIT);
    expect(await actionTitle(page.url())).toBe('FloatAI');
    expect(provider.requests).toHaveLength(before);
    await expect(page.locator('#q1-answer')).toHaveValue('');
    await expect(page.locator('#q2-answer')).toHaveValue('');
  } finally {
    await saveAnswerTrigger('selection');
    await page.close();
  }
});

test('click mode keeps the shortcut, the chat and other sites working as before', async () => {
  const page = await context.newPage();
  const previousAnswer = provider.answer;
  try {
    await saveAnswerTrigger('click');
    // A regular page: clicks do nothing, and the chat answers a selection.
    await page.goto(provider.pageUrl);
    await loadFloatAIHidden(page);
    const before = provider.requests.length;
    await page.locator('#p1').click();
    await page.waitForTimeout(CLICK_SETTLE_WAIT);
    expect(provider.requests).toHaveLength(before);
    await toggleFloatWindow(page);
    await selectContents(page, '#p2');
    await page.getByRole('button', { name: 'Спросить FloatAI', exact: true }).click();
    await expect(page.locator('.fa-md').last()).toContainText('Ответ мок-провайдера');
    expect(provider.requests).toHaveLength(before + 1);

    // On Moodle the shortcut still answers from a selection.
    await openMoodleQuiz(page);
    await selectWords(page, '#question-planet .qtext p', 'Red Planet');
    provider.answer = '{"answer":2}';
    await invokeAnswerShortcut(page.url());
    await expect(page.locator('#q3-venus')).toBeChecked();
    expect(provider.requests).toHaveLength(before + 2);
  } finally {
    provider.answer = previousAnswer;
    await saveAnswerTrigger('selection');
    await page.close();
  }
});

test('in click mode the shortcut without a selection loads FloatAI and says to click a question', async () => {
  const page = await context.newPage();
  const previousAnswer = provider.answer;
  try {
    await saveAnswerTrigger('click');
    await openMoodleQuiz(page);
    // FloatAI is not on this page yet. Pressing the shortcut once loads it, as the settings page tells click mode users.
    await invokeAnswerShortcut(page.url());
    await expect.poll(() => actionTitle(page.url())).toBe('FloatAI · Режим «По клику»: нажмите на текст вопроса');
    await expect(pageOverlays(page)).toHaveCount(0);
    provider.answer = '{"answer":"Paris"}';
    await conditionText(page, 'question-1').click();
    await expect(page.locator('#q1-answer')).toHaveValue('Paris');
  } finally {
    provider.answer = previousAnswer;
    await saveAnswerTrigger('selection');
    await page.close();
  }
});

test('a question picture the page cannot read is reported with advice that fits a question', async () => {
  const page = await context.newPage();
  try {
    await saveAnswerTrigger('click');
    await openMoodleQuiz(page, provider.openPageUrl);
    // Another origin without CORS: the browser does not let the page or FloatAI read this picture.
    const foreign = provider.origin.replace('localhost', '127.0.0.1');
    await page.evaluate((src) => new Promise<void>((resolve, reject) => {
      document.querySelector('#question-1 .qtext')!.insertAdjacentHTML('beforeend', `<img id="foreign-picture" src="${src}/fixture-red.svg" alt="">`);
      const image = document.querySelector<HTMLImageElement>('#foreign-picture')!;
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('The picture did not load'));
    }), foreign);
    await loadFloatAIHidden(page);
    const before = provider.requests.length;
    const advice = 'FloatAI · Сайт не даёт прочитать изображение 1. Ответьте на этот вопрос вручную';
    await conditionText(page, 'question-1').click();
    await expect.poll(() => actionTitle(page.url())).toBe(advice);
    // FloatAI collects the pictures of the whole question, so a smaller selection cannot help either.
    await resetActionTitle(page.url());
    await selectWords(page, '#question-1 .qtext p', 'capital of France');
    await invokeAnswerShortcut(page.url());
    await expect.poll(() => actionTitle(page.url())).toBe(advice);
    expect(provider.requests).toHaveLength(before);
    await expect(page.locator('#q1-answer')).toHaveValue('');
  } finally {
    await saveAnswerTrigger('selection');
    await page.close();
  }
});

test('a transparent question picture reaches the model on the background it has on the page', async () => {
  const page = await context.newPage();
  const previousAnswer = provider.answer;
  try {
    await saveAnswerTrigger('click');
    // Without the strict CSP, so the test can open the sent picture from its data URL.
    await openMoodleQuiz(page, provider.openPageUrl);
    await page.evaluate(() => new Promise<void>((resolve, reject) => {
      document.querySelector('#question-1 .qtext')!.insertAdjacentHTML('beforeend', '<img id="glyph" src="/fixture-glyph.svg" alt="">');
      const image = document.querySelector<HTMLImageElement>('#glyph')!;
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('The picture did not load'));
    }));
    await loadFloatAIHidden(page);
    const before = chatRequests().length;
    provider.answer = '{"answer":"Paris"}';
    await conditionText(page, 'question-1').click();
    await expect(page.locator('#q1-answer')).toHaveValue('Paris');
    expect(chatRequests()).toHaveLength(before + 1);
    const content = chatRequests().at(-1)?.body.messages?.find(({ role }) => role === 'user')?.content;
    const url = (Array.isArray(content) ? content : []).find((part) => part.type === 'image_url')?.image_url.url ?? '';
    // A provider may show transparent pixels as black, which hides a black icon. The corner must be the white page.
    const corner = await page.evaluate(async (src) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(image, 0, 0);
      return Array.from(ctx.getImageData(0, 0, 1, 1).data);
    }, url);
    expect(corner[3]).toBe(255);
    expect(Math.min(...corner.slice(0, 3))).toBeGreaterThan(240);
  } finally {
    provider.answer = previousAnswer;
    await saveAnswerTrigger('selection');
    await page.close();
  }
});

test('in click mode FloatAI loads itself again on the next quiz page of the tab where the user loaded it', async () => {
  const page = await context.newPage();
  const other = await context.newPage();
  const previousAnswer = provider.answer;
  try {
    await saveAnswerTrigger('click');
    await page.goto(`${provider.origin}/quiz/page-1.html`);
    await page.bringToFront();
    // The user loads FloatAI once with the shortcut and answers the first page.
    await invokeAnswerShortcut(page.url());
    await expect.poll(() => actionTitle(page.url())).toContain('нажмите на текст вопроса');
    provider.answer = '{"answer":"Paris"}';
    await page.locator('#question-1 .qtext p').click();
    await expect(page.locator('#q1-answer')).toHaveValue('Paris');

    // Next page: no icon and no shortcut, a click on the question answers it, and the window stays hidden.
    await page.locator('#next-page').click();
    await page.waitForURL(/page-2/);
    provider.answer = '{"answer":"5"}';
    const before = chatRequests().length;
    await page.locator('#question-2 .qtext p').click();
    await expect(page.locator('#q2-answer')).toHaveValue('5');
    expect(chatRequests()).toHaveLength(before + 1);
    await expect(pageOverlays(page)).toHaveCount(0);

    // A page with only a Cloze question has no .qtext. FloatAI still loads again there, and a click on the passage asks.
    // The test build has host access to localhost, so this checks the resume probe, not how long Chrome keeps activeTab.
    await page.locator('#next-page').click();
    await page.waitForURL(/page-3/);
    await expect.poll(() => floatAILoaded(sw, page)).toBe('bootstrap');
    expect(await page.locator('.que .qtext').count()).toBe(0);
    provider.answer = '{"parts":[]}';
    await page.locator('.que.multianswer .formulation p').first().click({ position: { x: 4, y: 6 } });
    await expect.poll(() => chatRequests().length).toBe(before + 2);
    await expect(pageOverlays(page)).toHaveCount(0);

    // A tab where the user never loaded FloatAI stays without it.
    await other.goto(`${provider.origin}/quiz/page-2.html`);
    await other.bringToFront();
    await other.locator('#question-2 .qtext p').click();
    await other.waitForTimeout(CLICK_SETTLE_WAIT);
    expect(await floatAILoaded(sw, other)).toBe('none');
    await expect(other.locator('#q2-answer')).toHaveValue('');

    // In selection mode the next page stays without FloatAI.
    await saveAnswerTrigger('selection');
    await page.bringToFront();
    await page.goto(`${provider.origin}/quiz/page-1.html`);
    await page.waitForTimeout(CLICK_SETTLE_WAIT);
    expect(await floatAILoaded(sw, page)).toBe('none');
    expect(chatRequests()).toHaveLength(before + 2);
  } finally {
    provider.answer = previousAnswer;
    await saveAnswerTrigger('selection');
    await other.close();
    await page.close();
  }
});

// ——— Moodle matching with drop-down lists ———

/**
 * A Moodle 4.5 matching question (question/type/match/renderer.php) added to the quiz of `openMoodleQuiz`.
 * Option values are opaque, as in a shuffled attempt, and the placeholder is not in English.
 */
async function addMatchingQuestion(page: Page, id: string, condition: string, rows: string[], options: Array<[string, string]>): Promise<void> {
  await page.evaluate(({ id, condition, rows, options }) => {
    const list = (key: number): string => `<select id="menu${id}_sub${key}" class="select custom-select ms-1" name="${id}:1_sub${key}"
      aria-describedby="${key === 0 ? `${id}_qtext ` : ''}${id}_sub${key}_itemtext"><option value="0" selected>Выбрать...</option>
      ${options.map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}</select>`;
    document.querySelector('#responseform .submitbtns')!.insertAdjacentHTML('beforebegin', `
      <div class="que match deferredfeedback notyetanswered" id="question-${id}">
        <div class="info"><h3 class="no">Question <span class="qno">9</span></h3><div class="state">Not yet answered</div></div>
        <div class="content"><div class="formulation">
          <div class="qtext" id="${id}_qtext"><p>${condition}</p></div>
          <div class="ablock"><table class="answer" role="presentation"><tbody>
            ${rows.map((text, key) => `<tr class="r${key % 2}"><td class="text" id="${id}_sub${key}_itemtext"><p>${text}</p></td>
              <td class="control"><label class="accesshide" for="menu${id}_sub${key}">Answer ${key + 1}</label>${list(key)}</td></tr>`).join('')}
          </tbody></table></div>
        </div></div>
      </div>`);
  }, { id, condition, rows, options });
}

const listValues = (page: Page, question: string): Promise<string[]> =>
  page.locator(`#question-${question} select`).evaluateAll((lists) => lists.map((list) => (list as HTMLSelectElement).value));

const INCIDENT_ROWS = [
  'A forklift tips over in the warehouse.',
  'A phishing email collects staff passwords.',
  'A wet floor makes a visitor slip in the lobby.',
  'Someone copies exam files from an unlocked laptop.',
  'An overheated battery starts a small fire in the lab.',
];

test('a Moodle matching question gets one request for all its lists in both modes, without submitting the form', async () => {
  const page = await context.newPage();
  const previousAnswer = provider.answer;
  const previousDelay = provider.delayMs;
  try {
    await openMoodleQuiz(page);
    // Security comes first in the lists, and the values say nothing about the answer.
    await addMatchingQuestion(page, 'incidents', 'Decide whether each incident is a safety issue or a security issue.', INCIDENT_ROWS, [['k7', 'Security'], ['b2', 'Safety']]);
    await addMatchingQuestion(page, 'capitals', 'Match each country with its capital.', ['France', 'Italy'], [['31', 'Rome'], ['12', 'Paris'], ['55', 'Berlin']]);
    // The student has answered the third row already.
    await page.locator('#menuincidents_sub2').selectOption('k7');
    const before = chatRequests().length;

    // Selection mode: a few words of one row are enough to name the whole question.
    provider.answer = '{"selections":[{"rowId":"R1","optionId":"O2"},{"rowId":"R2","optionId":"O1"},{"rowId":"R4","optionId":"O1"},{"rowId":"R5","optionId":"O2"}]}';
    await selectWords(page, '#incidents_sub1_itemtext p', 'phishing email');
    await invokeAnswerShortcut(page.url());
    await expect.poll(() => actionTitle(page.url())).toContain('Списки заполнены на странице');
    expect(chatRequests()).toHaveLength(before + 1);
    expect(await listValues(page, 'incidents')).toEqual(['b2', 'k7', 'k7', 'k7', 'b2']);
    expect(await listValues(page, 'capitals')).toEqual(['0', '0']);
    const events = (await page.locator('#responseform').getAttribute('data-events')) ?? '';
    expect(events).toContain(['sub0', 'sub1', 'sub3', 'sub4'].map((sub) => `input:menuincidents_${sub} change:menuincidents_${sub}`).join(' '));
    expect(await page.locator('#responseform').getAttribute('data-submitted')).toBeNull();
    expect(await selectedText(page)).toBe('');

    const quoted = quotedText(userContent(provider.requests.indexOf(chatRequests().at(-1)!)));
    expect(quoted).toBe(`Decide whether each incident is a safety issue or a security issue.\n\nСтроки и варианты (JSON):\n${JSON.stringify({
      rows: INCIDENT_ROWS.map((text, index) => ({ id: `R${index + 1}`, text, options: ['O1', 'O2'], ...(index === 2 ? { filled: 'O1' } : {}) })),
      options: [{ id: 'O1', text: 'Security' }, { id: 'O2', text: 'Safety' }],
    })}`);
    expect(JSON.stringify(userContent(provider.requests.indexOf(chatRequests().at(-1)!)))).not.toMatch(/Выбрать|Answer 1|Not yet answered|Question 9|k7|b2|Match each country|France|ATTEMPT-4242|Finish attempt/);

    // A question the page replaces while the model works is left alone.
    provider.answer = '{"selections":[{"rowId":"R1","optionId":"O2"},{"rowId":"R2","optionId":"O1"}]}';
    provider.delayMs = 1500;
    await selectWords(page, '#capitals_qtext p', 'Match each country');
    await invokeAnswerShortcut(page.url());
    await expect.poll(() => chatRequests().length).toBe(before + 2);
    await page.evaluate(() => {
      const question = document.querySelector('#question-capitals')!;
      question.replaceWith(question.cloneNode(true));
    });
    await expect.poll(() => actionTitle(page.url()), { timeout: 8000 }).toContain('Вопрос или ответ на странице изменился');
    expect(await listValues(page, 'capitals')).toEqual(['0', '0']);
    provider.delayMs = 0;

    // Click mode: a click on a list is the student's own, a click on a row text asks once for the whole question.
    // FloatAI is already on the page. Coming back to the tab brings it the new mode.
    await saveAnswerTrigger('click');
    await page.bringToFront();
    await page.waitForTimeout(500);
    await resetActionTitle(page.url());
    await page.locator('#menucapitals_sub0').click();
    await page.keyboard.press('Escape');
    await page.locator('#question-capitals label').first().click();
    await page.waitForTimeout(CLICK_SETTLE_WAIT);
    expect(chatRequests()).toHaveLength(before + 2);
    expect(await actionTitle(page.url())).toBe('FloatAI');

    await page.locator('#capitals_sub1_itemtext p').click();
    await expect.poll(() => actionTitle(page.url())).toContain('Списки заполнены на странице');
    expect(chatRequests()).toHaveLength(before + 3);
    expect(await listValues(page, 'capitals')).toEqual(['12', '31']);
    expect(await listValues(page, 'incidents')).toEqual(['b2', 'k7', 'k7', 'k7', 'b2']);
    expect(await page.locator('#responseform').getAttribute('data-submitted')).toBeNull();
    await expect(pageOverlays(page)).toHaveCount(0);

    // A filled question sends nothing.
    await page.locator('#capitals_qtext p').click();
    await expect.poll(() => actionTitle(page.url())).toContain('Все списки уже заполнены');
    expect(chatRequests()).toHaveLength(before + 3);
  } finally {
    provider.answer = previousAnswer;
    provider.delayMs = previousDelay;
    await saveAnswerTrigger('selection');
    await page.close();
  }
});

// ——— Moodle Cloze from actual core renderer captures ———
for (const trigger of ['selection', 'click'] as const) test(`Cloze mixed fields work in ${trigger} mode without selecting the whole passage`, async () => {
  const page = await context.newPage();
  const old = provider.answer;
  try {
    await saveAnswerTrigger(trigger);
    await openMoodleQuiz(page);
    const html = fs.readFileSync(path.resolve('tests/fixtures/cloze/C01-empty.html'), 'utf8');
    await page.evaluate((html) => {
      const root = new DOMParser().parseFromString(html, 'text/html').querySelector('.que')!;
      root.id = 'cloze-real';
      document.querySelector('#responseform')!.append(document.importNode(root, true));
    }, html);
    await loadFloatAIHidden(page);
    provider.answer = JSON.stringify({ parts: [{ partId: 'P1', value: 'Paris' }, { partId: 'P2', value: '5' }, { partId: 'P3', optionIds: ['O2'] }] });
    const before = chatRequests().length;
    if (trigger === 'selection') {
      await selectWords(page, '#cloze-real .formulation p', 'capital of France');
      await invokeAnswerShortcut(page.url());
    } else await page.locator('#cloze-real .formulation p').click({ position: { x: 4, y: 6 } });
    await expect.poll(() => actionTitle(page.url())).toContain('Cloze заполнен на странице');
    expect(chatRequests()).toHaveLength(before + 1);
    await expect(page.locator('#cloze-real input[type="text"]').nth(0)).toHaveValue('Paris');
    await expect(page.locator('#cloze-real input[type="text"]').nth(1)).toHaveValue('5');
    await expect(page.locator('#cloze-real select')).toHaveValue('1');
    const sent = quotedText(userContent(provider.requests.length - 1));
    expect(sent).toContain('capital of France is [P1]');
    expect(sent).not.toMatch(/sequencecheck|Not yet answered|Answer \d|sesskey/);
    expect(await page.locator('#responseform').getAttribute('data-submitted')).toBeNull();
    await expect(pageOverlays(page)).toHaveCount(0);
  } finally {
    provider.answer = old;
    await saveAnswerTrigger('selection');
    await page.close();
  }
});

test('Cloze delayed reply loses to a manual edit and clear', async () => {
  const page = await context.newPage();
  const old = provider.answer;
  try {
    await saveAnswerTrigger('selection');
    await openMoodleQuiz(page);
    const html = fs.readFileSync(path.resolve('tests/fixtures/cloze/C01-empty.html'), 'utf8');
    await page.evaluate((html) => {
      const root = new DOMParser().parseFromString(html, 'text/html').querySelector('.que')!;
      root.id = 'cloze-real'; document.querySelector('#responseform')!.append(document.importNode(root, true));
    }, html);
    await loadFloatAIHidden(page);
    provider.answer = JSON.stringify({ parts: [{ partId: 'P1', value: 'Paris' }, { partId: 'P2', value: '5' }, { partId: 'P3', optionIds: ['O2'] }] });
    provider.delayMs = 2000;
    const before = chatRequests().length;
    await selectWords(page, '#cloze-real .formulation p', 'capital of France');
    await invokeAnswerShortcut(page.url());
    await expect.poll(() => chatRequests().length).toBe(before + 1);
    const field = page.locator('#cloze-real input[type="text"]').first();
    await field.fill('manual'); await field.fill('');
    await expect.poll(() => actionTitle(page.url()), { timeout: 10000 }).toContain('Ответ изменён вручную');
    await expect(field).toHaveValue('');
    await expect(page.locator('#cloze-real select')).toHaveValue('');
  } finally {
    provider.answer = old; provider.delayMs = 0; await page.close();
  }
});

test('Ordering preserves a human move during the request and refuses another automatic attempt on that widget', async () => {
  const page = await context.newPage();
  const old = provider.answer;
  try {
    await saveAnswerTrigger('selection');
    await openMoodleQuiz(page);
    await page.evaluate(() => {
      const keys = ['a', 'b', 'c'].map((c) => `ordering_item_${c.repeat(32)}`);
      document.querySelector('#responseform')!.insertAdjacentHTML('beforeend', `<div id="order-human" class="que ordering notyetanswered"><div class="qtext"><p>Put numbers in ascending order.</p><div class="ablock"><div class="answer ordering"><ul class="sortablelist active">${['3', '1', '2'].map((text, i) => `<li class="sortableitem" id="${keys[i]}"><span data-itemcontent>${text}</span><button type="button" data-action="move-backward">Up</button><button type="button" data-action="move-forward">Down</button></li>`).join('')}</ul></div></div><input type="hidden" name="qhuman:1_response_42" value="${keys.join(',')}"></div></div>`);
      const q = document.querySelector('#order-human')!;
      const list = q.querySelector('ul')!;
      list.addEventListener('click', (e) => {
        const button = (e.target as Element).closest('button');
        const li = button?.closest('li');
        if (li?.previousElementSibling && button?.dataset.action === 'move-backward') {
          list.insertBefore(li, li.previousElementSibling);
          q.querySelector<HTMLInputElement>('input')!.value = [...list.children].map((n) => n.id).join(',');
        }
      });
    });
    await loadFloatAIHidden(page);
    provider.answer = '{"order":["I2","I3","I1"]}';
    provider.delayMs = 2000;
    const before = chatRequests().length;
    await selectWords(page, '#order-human .qtext p', 'ascending order');
    await invokeAnswerShortcut(page.url());
    await expect.poll(() => chatRequests().length).toBe(before + 1);
    await page.locator('#order-human li').last().locator('button[data-action="move-backward"]').click();
    await expect.poll(() => actionTitle(page.url()), { timeout: 10000 }).toContain('Порядок изменён вручную');
    expect(await page.locator('#order-human [data-itemcontent]').allTextContents()).toEqual(['3', '2', '1']);
    await selectWords(page, '#order-human .qtext p', 'ascending order'); await invokeAnswerShortcut(page.url());
    await expect.poll(() => actionTitle(page.url())).toContain('Порядок уже изменён');
    expect(chatRequests()).toHaveLength(before + 1);
  } finally { provider.answer = old; provider.delayMs = 0; await page.close(); }
});

// ——— Moodle "Select missing words" ———

type GapOption = [value: string, label: string];

/**
 * A Moodle 4.5 "Select missing words" question (question/type/gapselect/renderer.php) added to the quiz of
 * `openMoodleQuiz`. `{N}` in the passage is blank N; option values are shuffled choice keys.
 */
async function addGapQuestion(page: Page, id: string, passage: string, blanks: Array<{ group: number; options: GapOption[] }>, type = 'gapselect'): Promise<void> {
  await page.evaluate(({ id, passage, blanks, type }) => {
    const html = passage.replace(/\{(\d+)\}/g, (_, n: string) => {
      const { group, options } = blanks[Number(n) - 1]!;
      return `<span class="control group${group}"><label class="sr-only" for="${id}_p${n}">Blank ${n} Question 9</label>` +
        `<select id="${id}_p${n}" class="custom-select place${n}" name="${id}:1_p${n}"><option value="">&nbsp;</option>` +
        `${options.map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}</select> </span>`;
    });
    document.querySelector('#responseform .submitbtns')!.insertAdjacentHTML('beforebegin', `
      <div class="que ${type} deferredfeedback notyetanswered" id="question-${id}">
        <div class="info"><h3 class="no">Question <span class="qno">9</span></h3><div class="state">Not yet answered</div></div>
        <div class="content"><div class="formulation"><div class="qtext" id="${id}_text">${html}</div></div></div>
      </div>`);
  }, { id, passage, blanks, type });
}

const gapValues = (page: Page, question: string): Promise<string[]> =>
  page.locator(`#question-${question} select`).evaluateAll((lists) => lists.map((list) => (list as HTMLSelectElement).value));

const SCIENCE_PASSAGE = '<p>Water boils at {1} degrees Celsius at sea level, and it freezes at {2} degrees.</p>' +
  '<table><tbody><tr><th>Planet</th><th>Moons</th></tr><tr><td>Mars</td><td>{3}</td></tr><tr><td>Earth</td><td>{4}</td></tr></tbody></table>' +
  '<p>The Red Planet is {5}.</p>';
const TEMPERATURE_CHOICES: GapOption[] = [['3', '50'], ['1', '100'], ['2', '0']];
const MOON_CHOICES: GapOption[] = [['2', '1'], ['1', '2'], ['3', '0']];
const SCIENCE_BLANKS = [
  { group: 1, options: TEMPERATURE_CHOICES }, { group: 1, options: TEMPERATURE_CHOICES },
  { group: 2, options: MOON_CHOICES }, { group: 2, options: MOON_CHOICES },
  { group: 3, options: [['2', 'Venus'], ['1', 'Mars']] as GapOption[] },
];
// O1 50, O2 100, O3 0 (two groups), O4 1, O5 2, O6 Venus, O7 Mars.
const SCIENCE_ANSWER = '{"blanks":[{"blankId":"B1","optionId":"O2"},{"blankId":"B3","optionId":"O5"},{"blankId":"B4","optionId":"O4"},{"blankId":"B5","optionId":"O7"}]}';

test('a Moodle missing words question gets one request for all its blanks in both modes, keeps the user’s blank and never submits', async () => {
  const page = await context.newPage();
  const previousAnswer = provider.answer;
  const previousDelay = provider.delayMs;
  try {
    await openMoodleQuiz(page);
    await addGapQuestion(page, 'science', SCIENCE_PASSAGE, SCIENCE_BLANKS);
    await addGapQuestion(page, 'capitals', '<p>The capital of Italy is {1}, and the capital of Spain is {2}.</p>', [
      { group: 1, options: [['2', 'Madrid'], ['3', 'Lisbon'], ['1', 'Rome']] }, { group: 1, options: [['2', 'Madrid'], ['3', 'Lisbon'], ['1', 'Rome']] },
    ]);
    await addGapQuestion(page, 'cloze', '<p>The capital of France is {1}.</p>', [{ group: 1, options: [['1', 'Paris'], ['2', 'Rome']] }], 'multianswer');
    // The student has answered the second blank already: 0 degrees.
    await page.locator('#science_p2').selectOption('2');
    const before = chatRequests().length;

    // A reply that is not the JSON asked for, and one that puts Mars into a temperature blank, change nothing.
    provider.answer = 'B1 is 100 and B5 is Mars.';
    await selectWords(page, '#science_text p', 'Water boils');
    await invokeAnswerShortcut(page.url());
    await expect.poll(() => actionTitle(page.url())).toContain('Ответ модели не в нужном формате');
    provider.answer = SCIENCE_ANSWER.replace('"B1","optionId":"O2"', '"B1","optionId":"O7"');
    await selectWords(page, '#science_text p', 'Water boils');
    await invokeAnswerShortcut(page.url());
    await expect.poll(() => actionTitle(page.url())).toContain('Модель указала несуществующий вариант');
    expect(await gapValues(page, 'science')).toEqual(['', '2', '', '', '']);
    expect(chatRequests()).toHaveLength(before + 2);

    // Selection mode: a few words of the passage fill every empty blank with one request.
    provider.answer = SCIENCE_ANSWER;
    await selectWords(page, '#science_text p', 'Water boils');
    await invokeAnswerShortcut(page.url());
    await expect.poll(() => actionTitle(page.url())).toContain('Пропуски заполнены на странице');
    expect(chatRequests()).toHaveLength(before + 3);
    expect(await gapValues(page, 'science')).toEqual(['1', '2', '1', '2', '1']);
    expect(await gapValues(page, 'capitals')).toEqual(['', '']);
    const events = (await page.locator('#responseform').getAttribute('data-events')) ?? '';
    expect(events).toContain(['p1', 'p3', 'p4', 'p5'].map((n) => `input:science_${n} change:science_${n}`).join(' '));
    expect(await page.locator('#responseform').getAttribute('data-submitted')).toBeNull();

    const content = userContent(provider.requests.indexOf(chatRequests().at(-1)!));
    expect(quotedText(content)).toBe('Water boils at [B1] degrees Celsius at sea level, and it freezes at [B2] degrees.\n' +
      'Planet | Moons\nMars | [B3]\nEarth | [B4]\nThe Red Planet is [B5].\n\nПропуски и варианты (JSON):\n' + JSON.stringify({
      blanks: [
        { id: 'B1', options: ['O1', 'O2', 'O3'] }, { id: 'B2', options: ['O1', 'O2', 'O3'], filled: 'O3' },
        { id: 'B3', options: ['O4', 'O5', 'O3'] }, { id: 'B4', options: ['O4', 'O5', 'O3'] }, { id: 'B5', options: ['O6', 'O7'] },
      ],
      options: [
        { id: 'O1', text: '50' }, { id: 'O2', text: '100' }, { id: 'O3', text: '0' }, { id: 'O4', text: '1' },
        { id: 'O5', text: '2' }, { id: 'O6', text: 'Venus' }, { id: 'O7', text: 'Mars' },
      ],
    }));
    expect(JSON.stringify(content)).not.toMatch(/Blank 1|Not yet answered|Question 9|ATTEMPT-4242|Finish attempt|Italy|France|science_p/);

    // Click mode: a click on a list stays the student's, and a choice made while the model works wins even if undone.
    await saveAnswerTrigger('click');
    await page.bringToFront();
    await page.waitForTimeout(500);
    await resetActionTitle(page.url());
    await page.locator('#capitals_p1').click();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(CLICK_SETTLE_WAIT);
    expect(chatRequests()).toHaveLength(before + 3);
    expect(await actionTitle(page.url())).toBe('FloatAI');

    provider.answer = '{"blanks":[{"blankId":"B1","optionId":"O3"},{"blankId":"B2","optionId":"O1"}]}';
    provider.delayMs = 1500;
    await page.locator('#capitals_text p').click({ position: { x: 4, y: 6 } });
    await expect.poll(() => chatRequests().length).toBe(before + 4);
    await page.locator('#capitals_p2').selectOption('3');
    await page.locator('#capitals_p2').selectOption('');
    await expect.poll(() => actionTitle(page.url()), { timeout: 8000 }).toContain('Ответ изменён вручную');
    expect(await gapValues(page, 'capitals')).toEqual(['', '']);

    provider.delayMs = 0;
    await page.locator('#capitals_text p').click({ position: { x: 4, y: 6 } });
    await expect.poll(() => actionTitle(page.url())).toContain('Пропуски заполнены на странице');
    expect(chatRequests()).toHaveLength(before + 5);
    // O1 Madrid, O2 Lisbon, O3 Rome.
    expect(await gapValues(page, 'capitals')).toEqual(['1', '2']);

    // A Cloze question with a list looks similar, but it is another type: named, nothing sent, nothing changed.
    await page.locator('#cloze_text p').click({ position: { x: 4, y: 6 } });
    await expect.poll(() => actionTitle(page.url())).toContain('Не удалось прочитать все части Cloze');
    expect(chatRequests()).toHaveLength(before + 5);
    expect(await gapValues(page, 'cloze')).toEqual(['']);
    expect(await gapValues(page, 'science')).toEqual(['1', '2', '1', '2', '1']);
    expect(await page.locator('#responseform').getAttribute('data-submitted')).toBeNull();
    await expect(pageOverlays(page)).toHaveCount(0);
  } finally {
    provider.answer = previousAnswer;
    provider.delayMs = previousDelay;
    await saveAnswerTrigger('selection');
    await page.close();
  }
});


test('unreadable question media stops both answer modes before a request', async () => {
  const page = await context.newPage();
  try {
    await openMoodleQuiz(page);
    await page.evaluate(() => {
      const media = ['<svg width="100" height="50"><text x="5" y="20">diagram</text></svg>', '<canvas width="100" height="50"></canvas>', '<audio controls></audio>', '<video controls width="100" height="50"></video>', '<iframe title="task" src="about:blank"></iframe>', '<mjx-container style="display:block;width:100px;height:50px">formula</mjx-container>'];
      media.forEach((item, i) => {
        const html = `<div class="que shortanswer" id="media-${i}"><div class="qtext"><p>Read this task.</p>${item}</div><div class="answer"><input type="text" name="qmedia:${i + 1}_answer"></div></div>`;
        const q = new DOMParser().parseFromString(html, 'text/html').querySelector('.que')!;
        document.querySelector('#responseform')!.append(document.importNode(q, true));
      });
    });
    await loadFloatAIHidden(page);
    for (const mode of ['selection', 'click'] as const) {
      await saveAnswerTrigger(mode);
      for (let i = 0; i < 6; i++) {
        await sw.evaluate(async (url) => {
          const tab = (await chrome.tabs.query({})).find((t) => t.url === url);
          await chrome.action.setTitle({ tabId: tab?.id, title: 'FloatAI' });
        }, page.url());
        const before = chatRequests().length;
        if (mode === 'selection') { await selectWords(page, `#media-${i} .qtext p`, 'Read this task'); await invokeAnswerShortcut(page.url()); }
        else { await page.evaluate(() => document.getSelection()?.removeAllRanges()); await page.locator(`#media-${i} .qtext p`).click(); }
        await expect.poll(() => actionTitle(page.url())).toContain('неподдерживаемое медиа или формат формулы');
        expect(chatRequests()).toHaveLength(before);
        await expect(page.locator(`#media-${i} input`)).toHaveValue('');
      }
    }
  } finally { await saveAnswerTrigger('selection'); await page.close(); }
});


test('answer policy persists through options and reaches question requests in an open quiz', async () => {
  const page = await context.newPage(), options = await context.newPage();
  const old = provider.answer;
  try {
    await saveAnswerTrigger('click'); await openMoodleQuiz(page); await loadFloatAIHidden(page);
    await options.goto(`chrome-extension://${extensionId}/options.html`);
    const policy = options.getByLabel(/^Если данных недостаточно/);
    await policy.selectOption('strict');
    await options.getByRole('button', { name: 'Сохранить', exact: true }).click();
    await expect(options.getByText('Настройки сохранены')).toBeVisible();
    await options.reload(); await expect(policy).toHaveValue('strict');
    await page.bringToFront(); provider.answer = '{"answer":null,"reason":"Missing local definition"}';
    const before = chatRequests().length;
    await conditionText(page, 'question-planet').click();
    await expect.poll(() => chatRequests().length).toBe(before + 1);
    await expect.poll(() => actionTitle(page.url())).toContain('Модели не хватило данных');
    await expect(page.locator('#q3-mars')).not.toBeChecked();
    expect(chatRequests().at(-1)!.body.messages![0]!.content).not.toContain('режиме «Наиболее вероятный ответ»');
    await options.bringToFront(); await policy.selectOption('best_effort');
    await options.getByRole('button', { name: 'Сохранить', exact: true }).click();
    await expect(options.getByText('Настройки сохранены')).toBeVisible();
    await options.reload(); await expect(policy).toHaveValue('best_effort');
    await page.bringToFront(); provider.answer = '{"answer":1}';
    await conditionText(page, 'question-planet').click();
    await expect(page.locator('#q3-mars')).toBeChecked();
    expect(chatRequests()).toHaveLength(before + 2);
    expect(chatRequests().at(-1)!.body.messages![0]!.content).toContain('режиме «Наиболее вероятный ответ»');
    expect(await page.locator('#responseform').getAttribute('data-submitted')).toBeNull();
  } finally { provider.answer = old; await saveAnswerTrigger('selection'); await options.close(); await page.close(); }
});

test('an image-heavy history stays within the session storage budget as Chrome measures it', async () => {
  const measured = await sw.evaluate(async () => {
    type Hook = {
      newDialog(documentId: string, tabId: number, origin: string): { branches: unknown[] };
      saveDialog(d: unknown): Promise<boolean>;
      deleteDialogsForTab(tabId: number): Promise<string[]>;
    };
    const hook = (self as unknown as { __floataiTest: Hook }).__floataiTest;
    const area = chrome.storage.session as unknown as { getBytesInUse?: (keys: null) => Promise<number> };
    const image = (n: number): string => `data:image/png;base64,${String(n % 10).repeat(150 * 1024)}`;
    const tabs = Array.from({ length: 14 }, (_, i) => 990000 + i);
    for (const [i, tab] of tabs.entries()) {
      const d = hook.newDialog(`e2e-budget-${i}`, tab, 'https://localhost');
      d.branches.push({
        branchId: 'b', source: 'manual',
        turns: [{
          turnId: 't', kind: 'manual', status: 'done', startedAt: 1, answer: 'Ответ😀'.repeat(24000),
          images: Array.from({ length: 6 }, (_, n) => image(n + i)),
          quote: { text: 'Вопрос '.repeat(2800), length: 19600, hash: `h${i}`, hiddenExcluded: false, template: 'custom', translateLang: 'русский', customInstruction: '' },
        }],
      });
      await hook.saveDialog(d);
    }
    const all = await chrome.storage.session.get(null);
    const estimate = Object.entries(all).reduce((n, [k, v]) => n + k.length + new TextEncoder().encode(JSON.stringify(v)).length, 0);
    const inUse = typeof area.getBytesInUse === 'function' ? await area.getBytesInUse(null) : null;
    const dialogs = Object.keys(all).filter((k) => k.startsWith('dlg:e2e-budget-')).length;
    for (const tab of tabs) await hook.deleteDialogsForTab(tab);
    const left = Object.keys(await chrome.storage.session.get(null)).filter((k) => k.includes('e2e-budget-')).length;
    return { estimate, inUse, dialogs, left };
  });
  console.log(`[storage] bytes in use ${measured.inUse ?? 'n/a'}, JSON estimate ${measured.estimate}, dialogs kept ${measured.dialogs}`);
  expect(measured.inUse).not.toBeNull();
  // 3 MB of records + 4 MB of images is the FloatAI budget; Chrome's session quota is 10 MB.
  expect(measured.inUse!).toBeLessThanOrEqual(7.5 * 1024 * 1024);
  expect(measured.dialogs).toBeGreaterThan(0);
  expect(measured.dialogs).toBeLessThan(14);
  expect(measured.left).toBe(0);
});

test('opt-in diagnostics log local timings and token counts without any content', async () => {
  const page = await context.newPage();
  const options = await context.newPage();
  const previousAnswer = provider.answer;
  try {
    await options.goto(`chrome-extension://${extensionId}/options.html`);
    const send = (msg: unknown) => options.evaluate((m) => chrome.runtime.sendMessage(m), msg);
    await send({ type: 'OPT_SAVE_SETTINGS', settings: { diagnostics: true } });
    await send({ type: 'OPT_DIAG_CLEAR' });
    await openMoodleQuiz(page);
    for (let round = 0; round < 3; round++) {
      await page.locator('#q1-answer').fill('');
      await page.locator('#q2-answer').fill('');
      await selectContents(page, '#question-1 .qtext');
      provider.answer = '{"answer":"Paris"}';
      await invokeAnswerShortcut(page.url());
      await expect(page.locator('#q1-answer')).toHaveValue('Paris');
      await selectContents(page, '#question-2 .qtext');
      provider.answer = '{"answer":"5"}';
      await invokeAnswerShortcut(page.url());
      await expect(page.locator('#q2-answer')).toHaveValue('5');
    }
    const log = await send({ type: 'OPT_DIAG_GET' }) as { diagnostics: Array<{ phase: string; ms: number }> };
    const phases = new Set(log.diagnostics.map((s) => s.phase));
    for (const phase of ['extract', 'request', 'validate', 'apply', 'storage']) expect(phases).toContain(phase);
    const text = JSON.stringify(log.diagnostics);
    for (const secret of [API_KEY, 'Paris', 'capital', 'localhost', 'Bearer', 'ATTEMPT-4242']) expect(text).not.toContain(secret);
    const median = (phase: string): number => {
      const ms = log.diagnostics.filter((s) => s.phase === phase).map((s) => s.ms).sort((a, b) => a - b);
      return ms[Math.floor(ms.length / 2)] ?? 0;
    };
    console.log(`[diagnostics] medians ms: ${['extract', 'encode', 'request', 'validate', 'apply', 'storage'].map((p) => `${p}=${median(p)}`).join(' ')}`);
    await send({ type: 'OPT_SAVE_SETTINGS', settings: { diagnostics: false } });
    expect((await send({ type: 'OPT_DIAG_GET' }) as { diagnostics: unknown[] }).diagnostics).toEqual([]);
  } finally {
    provider.answer = previousAnswer;
    await options.close();
    await page.close();
  }
});
