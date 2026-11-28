import { chromium, expect, test, type BrowserContext, type Page, type Worker } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMockProvider, type MockProvider } from './mockProvider';

/**
 * Opt-in measurement of what automatic start costs on an ordinary HTTPS page: FLOATAI_PERF=1. It loads the test build
 * the way automatic start does ('auto' activation through the worker) and reads Chrome's own counters over CDP.
 * The numbers depend on the machine; compare runs on one machine only.
 */
const DIST = path.resolve(process.env.FLOATAI_DIST ?? 'dist-test');
const RUNS = Number(process.env.FLOATAI_PERF_RUNS ?? 7);

test.skip(!process.env.FLOATAI_PERF, 'Set FLOATAI_PERF=1 to measure startup');

let context: BrowserContext;
let sw: Worker;
let provider: MockProvider;

test.beforeAll(async () => {
  provider = await startMockProvider();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'floatai-perf-'));
  context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium', executablePath: process.env.FLOATAI_CHROMIUM, headless: true, ignoreHTTPSErrors: true,
    args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, '--ignore-certificate-errors'],
  });
  sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  await sw.evaluate(async () => {
    const { settings } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...(settings as object | undefined), autoStart: false, answerTrigger: 'click' } });
  });
});

test.afterAll(async () => {
  await context?.close();
  await provider?.close();
});

type Metrics = Record<string, number>;

async function metrics(page: Page): Promise<Metrics> {
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  const { metrics: list } = await cdp.send('Performance.getMetrics');
  await cdp.detach();
  return Object.fromEntries(list.map(({ name, value }) => [name, value]));
}

const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

test('automatic start on an ordinary HTTPS page', async () => {
  const inject: number[] = [];
  const script: number[] = [];
  const heap: number[] = [];
  const nodes: number[] = [];
  const task: number[] = [];
  const compile: number[] = [];
  const listeners: number[] = [];
  for (let run = 0; run < RUNS; run++) {
    const page = await context.newPage();
    await page.goto(provider.openPageUrl);
    await page.waitForLoadState('load');
    // Automatic start is off here, so the page has no FloatAI yet. The worker then loads it the way automatic start does.
    await page.evaluate(() => new Promise((r) => setTimeout(r, 300)));
    const before = await metrics(page);
    const took = await sw.evaluate(async (url) => {
      const tab = (await chrome.tabs.query({})).find((t) => t.url === url);
      if (tab?.id === undefined) throw new Error('tab not found');
      const t0 = performance.now();
      await (self as unknown as { __floataiTest: { injectInto(id: number, a: string): Promise<boolean> } }).__floataiTest.injectInto(tab.id, 'auto');
      return performance.now() - t0;
    }, page.url());
    await page.evaluate(() => new Promise((r) => setTimeout(r, 300)));
    const after = await metrics(page);
    inject.push(took);
    script.push(((after.ScriptDuration ?? 0) - (before.ScriptDuration ?? 0)) * 1000);
    heap.push(((after.JSHeapUsedSize ?? 0) - (before.JSHeapUsedSize ?? 0)) / 1024);
    nodes.push((after.Nodes ?? 0) - (before.Nodes ?? 0));
    task.push(((after.TaskDuration ?? 0) - (before.TaskDuration ?? 0)) * 1000);
    compile.push(((after.V8CompileDuration ?? 0) - (before.V8CompileDuration ?? 0)) * 1000);
    listeners.push((after.JSEventListeners ?? 0) - (before.JSEventListeners ?? 0));
    await page.close();
  }
  const sizes = Object.fromEntries(fs.readdirSync(DIST).filter((f) => f.endsWith('.js')).map((f) => [f, fs.statSync(path.join(DIST, f)).size]));
  const result = {
    dist: DIST, runs: RUNS, files: sizes,
    injectMs: Math.round(median(inject) * 10) / 10,
    scriptMs: Math.round(median(script) * 10) / 10,
    heapKb: Math.round(median(heap)),
    nodes: median(nodes),
    taskMs: Math.round(median(task) * 10) / 10,
    compileMs: Math.round(median(compile) * 10) / 10,
    listeners: median(listeners),
  };
  console.log(`[startup] ${JSON.stringify(result)}`);
  if (process.env.FLOATAI_PERF_OUT) fs.writeFileSync(process.env.FLOATAI_PERF_OUT, JSON.stringify(result, null, 2));
  expect(inject).toHaveLength(RUNS);
});
