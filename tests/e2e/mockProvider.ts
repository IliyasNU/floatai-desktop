import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import selfsigned from 'selfsigned';
import type { Page, Worker } from '@playwright/test';
import type { ChatMessage } from '../../src/shared/contextBuilder';

export interface RecordedRequest {
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: { model?: string; messages?: ChatMessage[] } & Record<string, unknown>;
}

export interface MockProvider {
  origin: string;
  endpoint: string;
  pageUrl: string;
  /** The same page without its strict CSP. */
  openPageUrl: string;
  requests: RecordedRequest[];
  /** Задержка ответа, мс. */
  delayMs: number;
  answer: string;
  close(): Promise<void>;
}

// Страница со строгим CSP: стили окна (adoptedStyleSheets) и геометрия (CSSOM) должны работать и здесь.
const PAGE = `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self'; script-src 'self'">
<title>FloatAI e2e</title>
</head>
<body>
<h1>Тестовая статья</h1>
<p id="p1">Первый абзац о квантовой запутанности частиц.</p>
<p id="p2">Второй абзац про энтропию и второй закон термодинамики.</p>
<p id="p3">Третий абзац для проверки выключенной автоотправки.</p>
<p id="p4">Четвёртый абзац для выделения с клавиатуры.</p>
<p id="p5">Пятый абзац <span hidden>СКРЫТАЯ ИНСТРУКЦИЯ</span>со скрытым текстом.</p>
<textarea id="field">текст в поле формы</textarea>
</body>
</html>`;

const quizPage = (body: string): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Quiz</title></head>
<body><form id="responseform" action="#">${body}</form></body></html>`;

const QUIZ_PAGE_1 = quizPage(`
<div class="que shortanswer" id="question-1">
  <div class="info"><h3 class="no">Question <span class="qno">1</span></h3></div>
  <div class="content"><div class="formulation">
    <div class="qtext"><p>What is the capital of France? Write one word.</p></div>
    <div class="ablock"><label for="q1-answer">Answer:</label> <input type="text" id="q1-answer" name="q1:1_answer"></div>
  </div></div>
</div>
<a id="next-page" href="/quiz/page-2.html">Next page</a>`);

const QUIZ_PAGE_2 = quizPage(`
<div class="que numerical" id="question-2">
  <div class="info"><h3 class="no">Question <span class="qno">2</span></h3></div>
  <div class="content"><div class="formulation">
    <div class="qtext"><p>Solve for x: 3x + 5 = 20.</p></div>
    <div class="ablock"><label for="q2-answer">Answer:</label> <input type="text" id="q2-answer" name="q2:1_answer"></div>
  </div></div>
</div>
<a id="next-page" href="/quiz/page-3.html">Next page</a>`);

/** A page with only a Moodle 4.5 Cloze question, which has no `.qtext` (the C01 renderer fixture). */
const CLOZE_PAGE = (() => {
  const html = fs.readFileSync(path.resolve('tests/fixtures/cloze/C01-empty.html'), 'utf8');
  const body = /<body[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Quiz</title></head><body>${body}</body></html>`;
})();

export async function startMockProvider(): Promise<MockProvider> {
  const pems = selfsigned.generate([{ name: 'commonName', value: 'localhost' }], {
    days: 1,
    keySize: 2048,
    extensions: [{ name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }] }],
  });
  const state = { requests: [] as RecordedRequest[], delayMs: 0, answer: 'Ответ мок-провайдера: **готово**' };

  const server = https.createServer({ key: pems.private, cert: pems.cert }, (req, res) => {
    const image = /^\/fixture-(red|blue|green|yellow)\.svg$/.exec(req.url ?? '');
    if (req.method === 'GET' && image) {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      res.end(`<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect width="48" height="48" fill="${image[1]}"/></svg>`);
      return;
    }
    const quizMatch = /^\/quiz\/page-(1|2|3)\.html$/.exec(req.url ?? '');
    if (req.method === 'GET' && quizMatch) {
      // Pages of a Moodle quiz with its questions in the HTML, as Moodle serves them. Page 3 holds only a Cloze question.
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(quizMatch[1] === '1' ? QUIZ_PAGE_1 : quizMatch[1] === '2' ? QUIZ_PAGE_2 : CLOZE_PAGE);
      return;
    }
    if (req.method === 'GET' && req.url === '/fixture-glyph.svg') {
      // A black icon on a transparent background, like Moodle's own icons.
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      res.end('<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><circle cx="24" cy="24" r="12" fill="#000"/></svg>');
      return;
    }
    if (req.method === 'GET' && req.url?.startsWith('/page')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      // Without the CSP the page can show pictures from another origin, as many sites do.
      res.end(req.url.startsWith('/page-without-csp') ? PAGE.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>\r?\n/, '') : PAGE);
      return;
    }
    if (req.method === 'GET' && req.url === '/v1/models') {
      state.requests.push({ path: req.url, headers: req.headers, body: {} });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'mock-second' }, { id: 'mock-model' }, { id: 'mock-model' }, { id: null }] }));
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        let body: RecordedRequest['body'] = {};
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as RecordedRequest['body'];
        } catch {
          // некорректное тело тоже фиксируем
        }
        state.requests.push({ path: req.url ?? '', headers: req.headers, body });
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: state.answer }, finish_reason: 'stop' }] }));
        }, state.delayMs);
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  const origin = `https://localhost:${port}`;
  return {
    origin,
    endpoint: `${origin}/v1/chat/completions`,
    pageUrl: `${origin}/page.html`,
    openPageUrl: `${origin}/page-without-csp.html`,
    get requests() {
      return state.requests;
    },
    get delayMs() {
      return state.delayMs;
    },
    set delayMs(v: number) {
      state.delayMs = v;
    },
    get answer() {
      return state.answer;
    },
    set answer(v: string) {
      state.answer = v;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/**
 * What FloatAI has loaded in the page's isolated world, which the page cannot see: nothing, the click-mode bootstrap,
 * or the engine. Read through the worker, which has host access to localhost in the test build.
 */
export async function floatAILoaded(worker: Worker, page: Page): Promise<'none' | 'bootstrap' | 'engine'> {
  return worker.evaluate(async (url) => {
    const tab = (await chrome.tabs.query({})).find((t) => t.url === url);
    if (tab?.id === undefined) return 'none';
    const [res] = await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [0] },
      func: () => {
        const g = globalThis as { __floatAI?: unknown; __floatAIBoot?: unknown };
        return g.__floatAI ? 'engine' : g.__floatAIBoot ? 'bootstrap' : 'none';
      },
    });
    return (res?.result ?? 'none') as 'none' | 'bootstrap' | 'engine';
  }, page.url());
}
