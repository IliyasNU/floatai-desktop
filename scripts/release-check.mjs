// Runs every check FloatAI has and reports passed, failed and skipped tests separately.
//   node scripts/release-check.mjs           local mode: browser tests whose stand is not running may skip
//   node scripts/release-check.mjs --strict  release mode: the Moodle stand and the production build are required,
//                                            and any skipped required test fails the check
// Browser tests use the Chromium from FLOATAI_CHROMIUM or .playwright/ (see README). They use mock providers only:
// they show that FloatAI reads, sends, checks and applies replies correctly, not that a model answers correctly.
// The Moodle tests reset the quiz attempt of the stand they use. Point them at a separate stand with
// FLOATAI_STAND_URL (and run that stand with FLOATAI_STAND_PROJECT and FLOATAI_STAND_PORT), never at a stand that
// someone else relies on.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const strict = process.argv.includes('--strict');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'floatai-check-'));
const env = { ...process.env, ...(strict ? { FLOATAI_REQUIRE_MOODLE: '1', FLOATAI_REQUIRE_PRODUCTION: '1' } : {}) };
/** Browser specs a release needs. Opt-in measurements (startupPerf) may skip in both modes. */
const REQUIRED = ['extension.spec.ts', 'autoStart.spec.ts', 'moodle-stand.spec.ts', 'production.spec.ts'];

const results = [];
function run(name, command, args) {
  const started = Date.now();
  const r = spawnSync(command, args, { stdio: 'inherit', env, shell: process.platform === 'win32' });
  results.push({ name, ok: r.status === 0, seconds: Math.round((Date.now() - started) / 1000) });
  return r.status === 0;
}

run('typecheck', npm, ['run', 'typecheck']);
run('lint', npm, ['run', 'lint']);
const unitFile = path.join(out, 'unit.json');
run('unit and DOM tests', npx, ['vitest', 'run', '--reporter=default', '--reporter=json', `--outputFile=${unitFile}`]);
run('production build', npm, ['run', 'build']);
run('test build', npm, ['run', 'build:test']);
const e2eFile = path.join(out, 'e2e.json');
const e2eEnv = { ...env, PLAYWRIGHT_JSON_OUTPUT_NAME: e2eFile };
{
  const started = Date.now();
  const r = spawnSync(npx, ['playwright', 'test', '--reporter=list,json'], { stdio: 'inherit', env: e2eEnv, shell: process.platform === 'win32' });
  results.push({ name: 'browser tests', ok: r.status === 0, seconds: Math.round((Date.now() - started) / 1000) });
}

const counts = { passed: 0, failed: 0, skipped: 0 };
function unitCounts() {
  if (!fs.existsSync(unitFile)) return null;
  const j = JSON.parse(fs.readFileSync(unitFile, 'utf8'));
  return { passed: j.numPassedTests ?? 0, failed: j.numFailedTests ?? 0, skipped: (j.numPendingTests ?? 0) + (j.numTodoTests ?? 0) };
}

/** Counts by spec file from the Playwright JSON report. */
function e2eCounts() {
  if (!fs.existsSync(e2eFile)) return null;
  const j = JSON.parse(fs.readFileSync(e2eFile, 'utf8'));
  const files = {};
  const walk = (suite, file) => {
    const f = suite.file ? path.basename(suite.file) : file;
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests ?? []) {
        const c = (files[f] ??= { passed: 0, failed: 0, skipped: 0 });
        const status = t.status; // expected, unexpected, skipped, flaky
        if (status === 'skipped') c.skipped++;
        else if (status === 'expected' || status === 'flaky') c.passed++;
        else c.failed++;
      }
    }
    for (const child of suite.suites ?? []) walk(child, f);
  };
  for (const suite of j.suites ?? []) walk(suite, '');
  return files;
}

const unit = unitCounts();
const e2e = e2eCounts();
console.log('\nFloatAI check summary', strict ? '(strict release mode)' : '(local mode)');
for (const r of results) console.log(`  ${r.ok ? 'ok  ' : 'FAIL'} ${r.name} (${r.seconds} s)`);
if (unit) {
  console.log(`  unit and DOM: ${unit.passed} passed, ${unit.failed} failed, ${unit.skipped} skipped`);
  for (const k of Object.keys(counts)) counts[k] += unit[k];
}
let requiredSkipped = 0;
if (e2e) {
  for (const [file, c] of Object.entries(e2e).sort()) {
    const required = REQUIRED.includes(file);
    if (required) requiredSkipped += c.skipped;
    console.log(`  browser ${file}: ${c.passed} passed, ${c.failed} failed, ${c.skipped} skipped${required ? '' : ' (optional)'}`);
    for (const k of Object.keys(counts)) counts[k] += c[k];
  }
  for (const file of REQUIRED) if (!e2e[file]) console.log(`  browser ${file}: not run`);
}
console.log(`  total: ${counts.passed} passed, ${counts.failed} failed, ${counts.skipped} skipped`);
console.log('  Mock-provider tests check FloatAI itself. They are no evidence of how accurately a model answers.');

const missing = e2e ? REQUIRED.filter((f) => !e2e[f]).length : REQUIRED.length;
const failed = results.some((r) => !r.ok) || counts.failed > 0 || !unit || !e2e || (strict && (requiredSkipped > 0 || missing > 0));
if (strict && requiredSkipped) console.log(`  FAIL: ${requiredSkipped} required browser tests were skipped in strict mode`);
process.exit(failed ? 1 : 0);
