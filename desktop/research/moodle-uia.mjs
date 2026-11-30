// Research: what Windows UI Automation exposes of Moodle quiz questions in Chrome, and whether answers can be applied
// through UI Automation alone. Uses the local Moodle stand only (never a real university attempt).
//
//   FLOATAI_STAND_PROJECT=floatai-moodle-stand-hardening FLOATAI_STAND_PORT=8766 node research/moodle-uia.mjs
//
// Playwright starts Chrome and reads the DOM only to check the results; every read and every action under test goes
// through FloatAIHelper.exe (UI Automation), as the desktop app would do it.
import { chromium } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..');
const stand = JSON.parse(readFileSync(join(repo, 'tests', 'moodle-stand', 'stand.json'), 'utf8'));
const port = process.env.FLOATAI_STAND_PORT || '8765';
const url = `http://localhost:${port}`;
const outDir = join(here, 'out');
mkdirSync(outDir, { recursive: true });

// ---------- helper ----------
const helper = spawn(join(here, '..', 'out', 'helper', 'FloatAIHelper.exe'), [], { stdio: ['pipe', 'pipe', 'inherit'] });
const waiting = new Map();
let nextId = 1;
const ready = new Promise((r) => {
  createInterface({ input: helper.stdout }).on('line', (line) => {
    const m = JSON.parse(line);
    if (m.ready) return r();
    const w = waiting.get(m.id);
    if (w) {
      waiting.delete(m.id);
      w(m);
    }
  });
});
async function call(cmd, args = {}) {
  await ready;
  const id = nextId++;
  return new Promise((r) => {
    waiting.set(id, r);
    helper.stdin.write(`${JSON.stringify({ ...args, id, cmd })}\n`);
  });
}

// ---------- tree helpers ----------
function* walk(n, parent = null) {
  yield [n, parent];
  for (const c of n.children ?? []) yield* walk(c, n);
}
const findAid = (tree, aid) => {
  for (const [n] of walk(tree)) if (n.aid === aid) return n;
  return null;
};
/** Chrome leaves Moodle's question containers out of the control view; each question starts at its "Question N" heading (h3.no). */
function segments(tree) {
  const form = findAid(tree, 'responseform');
  const segs = [];
  for (const [n] of walk(form ?? { children: [] })) {
    if (n.cls === 'no') segs.push({ children: [], heading: n.name });
    else if (segs.length) segs[segs.length - 1].children.push({ ...n, children: [] });
  }
  return segs;
}
const norm = (s) => s.replace(/\s+/g, ' ').trim().toLowerCase();
function texts(node) {
  const out = [];
  for (const [n] of walk(node)) if (n.name) out.push(n.name);
  return out;
}
function controls(node) {
  const list = [];
  for (const [n] of walk(node)) {
    if (['RadioButton', 'CheckBox', 'Edit', 'ComboBox', 'ListItem', 'Document', 'Button', 'Image', 'Hyperlink', 'List', 'Group', 'Slider', 'Spinner'].includes(n.type)) {
      list.push({ type: n.type, name: n.name.slice(0, 80), aid: n.aid, rid: n.rid, patterns: n.patterns, value: n.value, readOnly: n.readOnly, selected: n.selected, toggle: n.toggle, expand: n.expand, offscreen: !!n.offscreen });
    }
  }
  return list;
}
/** Share of words of the DOM text that UI Automation also exposes (a rough measure of what a reader would get). */
function coverage(domText, uiaTexts) {
  const words = norm(domText).split(' ').filter((w) => w.length > 2);
  if (words.length === 0) return 1;
  const hay = norm(uiaTexts.join(' '));
  return words.filter((w) => hay.includes(w)).length / words.length;
}

// ---------- browser ----------
execFileSync('node', [join(repo, 'tests', 'moodle-stand', 'stand.mjs'), 'reset'], { stdio: 'pipe' });
const info = execFileSync('node', [join(repo, 'tests', 'moodle-stand', 'stand.mjs'), 'info'], { encoding: 'utf8' }).trim().split('\n').at(-1);
const cmid = JSON.parse(info).cmid;
const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'floatai-uia-')), {
  channel: 'chrome',
  headless: false,
  viewport: null,
  args: ['--window-position=0,0', '--window-size=1280,900', '--no-first-run'],
});
const page = context.pages()[0] ?? (await context.newPage());
await page.goto(`${url}/login/index.php`);
await page.waitForLoadState('networkidle');
await page.fill('#username', stand.student);
await page.fill('#password', stand.password);
await Promise.all([page.waitForURL((u) => !u.pathname.startsWith('/login/')), page.click('#loginbtn')]);
await page.goto(`${url}/mod/quiz/view.php?id=${cmid}`);
await page.locator('button:has-text("Attempt quiz"), button:has-text("Continue your attempt"), button:has-text("Re-attempt quiz")').first().click();
const confirm = page.locator('#id_submitbutton');
if (await confirm.isVisible().catch(() => false)) await confirm.click();
await page.waitForURL(/attempt\.php/);
await page.bringToFront();
await page.waitForTimeout(500);
const fg = await call('foreground');
const hwnd = fg.window.hwnd;
if (!/chrome/i.test(fg.window.process)) throw new Error(`Chrome is not in front: ${fg.window.process}`);
await call('activate', { hwnd });
const attemptId = new URL(page.url()).searchParams.get('attempt');

const report = { moodle: url, chrome: fg.window.process, startedAt: new Date().toISOString(), questions: [] };
const applied = [];

async function dump() {
  // the first request turns on Chrome's accessibility tree; ask twice
  await call('dumpTree', { hwnd, maxDepth: 80, maxNodes: 200 });
  await page.waitForTimeout(300);
  const r = await call('dumpTree', { hwnd, maxDepth: 120, maxNodes: 12000 });
  return r.tree;
}

async function domState(selector) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    if (el instanceof HTMLInputElement && (el.type === 'radio' || el.type === 'checkbox')) return { checked: el.checked };
    if (el instanceof HTMLSelectElement) return { value: el.value, text: el.selectedOptions[0]?.textContent?.trim() ?? '' };
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return { value: el.value };
    return { text: el.textContent?.trim() ?? '' };
  }, selector);
}

async function events() {
  return page.evaluate(() => window.__uiaEvents ?? {});
}

let pageNo = 0;
for (;;) {
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => {
    window.__uiaEvents = {};
    for (const type of ['input', 'change', 'click']) {
      document.addEventListener(type, (e) => {
        const t = e.target;
        const key = `${type}:${t?.name || t?.id || t?.tagName}`;
        window.__uiaEvents[key] = (window.__uiaEvents[key] ?? 0) + 1;
      }, true);
    }
  });
  const ques = await page.$$eval('.que', (els) =>
    els.map((q) => ({
      id: q.id,
      qtype: [...q.classList].find((c) => !['que', 'deferredfeedback', 'notyetanswered', 'answersaved', 'invalidanswer', 'notanswered'].includes(c)) ?? '',
      qtext: q.querySelector('.qtext')?.textContent ?? '',
      answerText: q.querySelector('.answer, .ablock, .formulation')?.textContent ?? '',
      inputs: [...q.querySelectorAll('input:not([type=hidden]), select, textarea')].map((i) => ({ name: i.name, type: i.type || i.tagName.toLowerCase(), id: i.id })),
    })),
  );
  let tree = await dump();
  writeFileSync(join(outDir, `page-${pageNo}.json`), JSON.stringify(tree, null, 1));
  const segs = segments(tree);
  report.pages = report.pages ?? [];
  report.pages.push({ page: pageNo, questionsInDom: ques.length, segmentsInUia: segs.length });
  for (const [qi, q] of ques.entries()) {
    const seg = segs.length === ques.length ? segs[qi] : null;
    const node = seg ? { ...seg, children: seg.children } : null;
    const doc = tree;
    const entry = { page: pageNo, id: q.id, qtype: q.qtype, heading: seg?.heading ?? null, segmented: !!node, inputs: q.inputs.length, experiments: [] };
    report.questions.push(entry);
    if (!node) continue;
    const t = texts(node);
    entry.questionTextCoverage = Number(coverage(q.qtext, t).toFixed(2));
    entry.formulationCoverage = Number(coverage(q.answerText, t).toFixed(2));
    entry.controls = controls(node).filter((c) => !/flag|clear my choice/i.test(c.name));
    // what the DOM inputs look like through UI Automation: matched by HTML id (Chrome exposes it as AutomationId)
    entry.inputMatches = q.inputs.map((i) => {
      const n = i.id ? findAid(doc, i.id) : null;
      return { name: i.name, type: i.type, uia: n ? { type: n.type, name: n.name.slice(0, 60), patterns: n.patterns } : null };
    });

    // ---- try to apply through UI Automation ----
    const tryAct = async (label, input, action, value, check) => {
      const n = input.id ? findAid(tree, input.id) : null;
      if (!n) return entry.experiments.push({ label, input: input.name, result: 'not exposed' });
      const before = await domState(`[id="${input.id}"]`);
      const r = await call('act', { hwnd, runtimeId: n.rid, action, value });
      await page.waitForTimeout(250);
      const after = await domState(`[id="${input.id}"]`);
      const ok = r.ok && check(after, before);
      entry.experiments.push({ label, input: input.name, action, ok, error: r.ok ? undefined : r.error, before, after });
      if (ok) applied.push({ page: pageNo, selector: `[id="${input.id}"]`, expect: after });
    };
    const radios = q.inputs.filter((i) => i.type === 'radio');
    // Moodle adds a hidden "clear my choice" radio; use the last radio that UI Automation exposes
    const exposedRadios = radios.filter((r) => r.id && findAid(tree, r.id));
    if (radios.length) await tryAct('radio', exposedRadios[exposedRadios.length - 1] ?? radios[0], 'select', '', (a) => a?.checked === true);
    const areas = q.inputs.filter((i) => i.type === 'textarea');
    if (areas.length && findAid(tree, areas[0].id)) await tryAct('essay', areas[0], 'setValue', 'uia essay draft', (a) => a?.value === 'uia essay draft');
    if (q.qtype === 'ordering') {
      const order = () => page.$$eval(`#${q.id} .sortablelist li`, (els) => els.map((e) => e.id));
      const before = await order();
      let down = null;
      for (const [n] of walk(seg ?? { children: [] })) if (n.type === 'Button' && /move (down|right)/i.test(n.name)) { down = n; break; }
      const r = down ? await call('act', { hwnd, runtimeId: down.rid, action: 'invoke' }) : null;
      await page.waitForTimeout(400);
      const after = await order();
      const ok = !!r?.ok && before[0] === after[1] && before[1] === after[0];
      entry.experiments.push({ label: 'order', ok, before, after });
      const hidden = await page.$eval(`#${q.id} input[type=hidden][name$="_response_${q.id.split('-').pop()}"], #${q.id} input[type=hidden][name*="response"]`, (e) => e.name).catch(() => null);
      if (ok && hidden) applied.push({ page: pageNo, selector: `[name="${hidden}"]`, expect: await domState(`[name="${hidden}"]`) });
    }
    const checks = q.inputs.filter((i) => i.type === 'checkbox' && !/flag/i.test(i.name));
    if (checks.length) await tryAct('checkbox', checks[0], 'toggle', '', (a, b) => a?.checked !== b?.checked);
    const texts1 = q.inputs.filter((i) => i.type === 'text');
    if (texts1.length) await tryAct('text', texts1[0], 'setValue', q.qtype.includes('numerical') || q.qtype.includes('calculated') ? '42' : 'uia test', (a) => a?.value === (q.qtype.includes('numerical') || q.qtype.includes('calculated') ? '42' : 'uia test'));
    const selects = q.inputs.filter((i) => i.type === 'select-one');
    if (selects.length) {
      const s = selects[0];
      const sn = findAid(tree, s.id);
      if (!sn) entry.experiments.push({ label: 'select', input: s.name, result: 'not exposed' });
      else {
        const exp = await call('act', { hwnd, runtimeId: sn.rid, action: 'expand' });
        await page.waitForTimeout(400);
        const t2 = await dump();
        const sn2 = findAid(t2, s.id);
        const items = [];
        for (const [n] of walk(sn2 ?? {})) if (n.type === 'ListItem') items.push(n);
        let r = null;
        const pick = items.find((i, k) => k > 0 && i.name && !/choose/i.test(i.name));
        if (pick) r = await call('act', { hwnd, runtimeId: pick.rid, action: 'select' });
        await call('act', { hwnd, runtimeId: sn.rid, action: 'collapse' });
        await page.waitForTimeout(300);
        const after = await domState(`[id="${s.id}"]`);
        const ok = !!pick && !!r?.ok && after?.text === pick.name;
        entry.experiments.push({ label: 'select', input: s.name, expandOk: exp.ok, optionsExposed: items.length, picked: pick?.name, ok, after });
        if (ok) applied.push({ page: pageNo, selector: `[id="${s.id}"]`, expect: after });
        tree = t2;
      }
    }
    entry.events = await events();
  }
  // Moodle's own "Next page" submits and saves the page
  const next = page.locator('#responseform input[name="next"]');
  const label = await next.getAttribute('value').catch(() => null);
  if (!label) break;
  // On the last page the button opens the summary (it saves the page; it does not submit the attempt)
  await Promise.all([page.waitForURL(/attempt\.php|summary\.php/), next.click()]);
  if (/finish/i.test(label)) break;
  pageNo++;
}

// Saved on the server? Reopen each page (Next already submitted it) and compare.
for (const a of applied) {
  await page.goto(`${url}/mod/quiz/attempt.php?attempt=${attemptId}&cmid=${cmid}&page=${a.page}`);
  const now = await domState(a.selector);
  a.persisted = JSON.stringify(now) === JSON.stringify(a.expect);
  a.now = now;
}
report.persistence = applied;
writeFileSync(join(outDir, 'report.json'), JSON.stringify(report, null, 1));

// ---------- short summary ----------
const rows = report.questions.map((q) => {
  const ex = q.experiments.map((e) => `${e.label}:${e.ok === undefined ? e.result : e.ok ? 'ok' : `no(${e.error ?? ''})`}`).join(' ');
  const saved = applied.filter((a) => a.selector.includes(q.id.replace('question-', ''))).length;
  return `${q.page}\t${q.qtype.padEnd(16)}\tseg=${q.segmented}\tqtext=${q.questionTextCoverage}\tform=${q.formulationCoverage}\t${ex}`;
});
console.log(rows.join('\n'));
console.log(`persisted ${applied.filter((a) => a.persisted).length}/${applied.length}`);
await context.close();
helper.kill();
