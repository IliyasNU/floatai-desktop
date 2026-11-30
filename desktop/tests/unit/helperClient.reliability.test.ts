/**
 * Fault tolerance of the helper client. child_process.spawn is replaced by a fake process with controllable stdin,
 * stdout and stderr, so no real helper (and no UI Automation) runs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

class FakeProc extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  written: Array<Record<string, unknown>> = [];
  killed = false;
  /** Set to make the next write fail through its callback. */
  failWrite: Error | null = null;
  stdin: Writable;
  constructor() {
    super();
    this.stdin = new Writable({
      write: (chunk: Buffer, _enc, cb) => {
        if (this.failWrite) return cb(this.failWrite);
        for (const line of chunk.toString().split('\n').filter(Boolean)) this.written.push(JSON.parse(line) as Record<string, unknown>);
        cb();
      },
    });
  }
  send(obj: unknown): void {
    this.stdout.write(`${typeof obj === 'string' ? obj : JSON.stringify(obj)}\n`);
  }
  ready(): void {
    this.send({ ready: true, version: 1 });
  }
  reply(id: unknown, extra: Record<string, unknown> = {}): void {
    this.send({ id, ok: true, ...extra });
  }
  kill(): boolean {
    if (this.killed) return true;
    this.killed = true;
    setTimeout(() => this.emit('exit', null, 'SIGTERM'), 0);
    return true;
  }
  crash(code = 1): void {
    this.emit('exit', code, null);
  }
}

const spawned: FakeProc[] = [];
const spawnMode = vi.hoisted(() => ({ throwNext: false, errorNext: false }));

vi.mock('node:child_process', () => ({
  spawn: vi.fn(() => {
    if (spawnMode.throwNext) {
      spawnMode.throwNext = false;
      throw Object.assign(new Error('spawn EACCES'), { code: 'EACCES' });
    }
    const p = new FakeProc();
    spawned.push(p);
    if (spawnMode.errorNext) {
      spawnMode.errorNext = false;
      setTimeout(() => p.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })), 0);
    }
    return p;
  }),
}));

const { HelperClient, HelperError } = await import('../../src/platform/windows/helperClient');

const exe = join(mkdtempSync(join(tmpdir(), 'floatai-helper-')), 'FloatAIHelper.exe');
writeFileSync(exe, '');

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 1000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('condition not met');
    await tick(2);
  }
}

/** Records how each promise settled, to check that it settles exactly once and with what. */
function track<T>(p: Promise<T>) {
  const t = { settled: 0, value: undefined as T | undefined, error: undefined as unknown };
  p.then(
    (v) => {
      t.settled++;
      t.value = v;
    },
    (e: unknown) => {
      t.settled++;
      t.error = e;
    },
  );
  return t;
}

let unhandled: unknown[] = [];
const onUnhandled = (e: unknown) => unhandled.push(e);
const logs: string[] = [];

beforeEach(() => {
  spawned.length = 0;
  spawnMode.throwNext = false;
  spawnMode.errorNext = false;
  unhandled = [];
  logs.length = 0;
  process.on('unhandledRejection', onUnhandled);
});
afterEach(() => {
  process.off('unhandledRejection', onUnhandled);
  vi.useRealTimers();
  expect(unhandled).toEqual([]);
});

const client = () => new HelperClient(exe, (m) => logs.push(m));

describe.skipIf(process.platform !== 'win32')('HelperClient', () => {
  it('works normally: ready, request, answer', async () => {
    const c = client();
    const r = track(c.request('ping'));
    await until(() => spawned.length === 1);
    spawned[0]!.ready();
    await until(() => spawned[0]!.written.length === 1);
    expect(spawned[0]!.written[0]).toMatchObject({ cmd: 'ping', id: 1 });
    expect(c.idle).toBe(false);
    spawned[0]!.reply(1, { pong: true });
    await until(() => r.settled === 1);
    expect(r.value).toMatchObject({ pong: true });
    expect(c.idle).toBe(true);
    expect(c.sessionId).toBe(1);
  });

  it('a helper that never sends ready: the request fails after the start timeout and the next one starts a new process', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const c = client();
    const r = track(c.request('ping', {}, 60_000));
    await vi.advanceTimersByTimeAsync(5001);
    expect(r.settled).toBe(1);
    expect((r.error as InstanceType<typeof HelperError>).code).toBe('helper_unavailable');
    expect(spawned[0]!.killed).toBe(true);
    await vi.advanceTimersByTimeAsync(10);
    const r2 = track(c.request('ping', {}, 60_000));
    await vi.advanceTimersByTimeAsync(1);
    expect(spawned).toHaveLength(2);
    expect(c.sessionId).toBe(2);
    spawned[1]!.ready();
    await vi.advanceTimersByTimeAsync(1);
    spawned[1]!.reply(spawned[1]!.written[0]!.id);
    await vi.advanceTimersByTimeAsync(1);
    expect(r2.settled).toBe(1);
    expect(r2.error).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('spawn reports an error: the request fails, and a later request tries again', async () => {
    spawnMode.errorNext = true;
    const c = client();
    const r = track(c.request('ping'));
    await until(() => r.settled === 1);
    expect((r.error as InstanceType<typeof HelperError>).code).toBe('helper_unavailable');
    const r2 = track(c.request('ping'));
    await until(() => spawned.length === 2);
    spawned[1]!.ready();
    await until(() => spawned[1]!.written.length === 1);
    spawned[1]!.reply(spawned[1]!.written[0]!.id);
    await until(() => r2.settled === 1);
    expect(r2.error).toBeUndefined();
  });

  it('spawn throws at once: the request fails, and a later request tries again instead of failing forever', async () => {
    spawnMode.throwNext = true;
    const c = client();
    const r = track(c.request('ping'));
    await until(() => r.settled === 1);
    expect(r.error).toBeInstanceOf(HelperError);
    const r2 = track(c.request('ping'));
    await until(() => spawned.length === 1, 500);
    spawned[0]!.ready();
    await until(() => spawned[0]!.written.length === 1);
    spawned[0]!.reply(spawned[0]!.written[0]!.id);
    await until(() => r2.settled === 1);
    expect(r2.error).toBeUndefined();
  });

  it('the process exits before ready: the request fails; a later request starts a new process', async () => {
    const c = client();
    const r = track(c.request('ping'));
    await until(() => spawned.length === 1);
    spawned[0]!.crash();
    await until(() => r.settled === 1);
    expect((r.error as InstanceType<typeof HelperError>).code).toBe('helper_unavailable');
    const r2 = track(c.request('ping'));
    await until(() => spawned.length === 2);
    expect(c.sessionId).toBe(2);
    spawned[1]!.ready();
    await until(() => spawned[1]!.written.length === 1);
    spawned[1]!.reply(spawned[1]!.written[0]!.id);
    await until(() => r2.settled === 1);
    expect(r2.error).toBeUndefined();
  });

  it('the process exits after ready: every waiting command fails once, none is sent again', async () => {
    const c = client();
    const a = track(c.request('insert', { text: 'x' }));
    await until(() => spawned.length === 1);
    spawned[0]!.ready();
    const b = track(c.request('snapshot'));
    await until(() => spawned[0]!.written.length === 2);
    spawned[0]!.crash();
    await until(() => a.settled === 1 && b.settled === 1);
    expect([a, b].map((t) => (t.error as InstanceType<typeof HelperError>).code)).toEqual(['helper_unavailable', 'helper_unavailable']);
    const r = track(c.request('ping'));
    await until(() => spawned.length === 2);
    spawned[1]!.ready();
    await until(() => spawned[1]!.written.length === 1);
    // the new process gets only the new command
    expect(spawned[1]!.written.map((w) => w.cmd)).toEqual(['ping']);
    spawned[1]!.reply(spawned[1]!.written[0]!.id);
    await until(() => r.settled === 1);
    await tick(10);
    expect([a.settled, b.settled, r.settled]).toEqual([1, 1, 1]);
  });

  it('a write that fails rejects the command, restarts the helper and does not repeat it', async () => {
    const c = client();
    const r0 = track(c.request('ping'));
    await until(() => spawned.length === 1);
    spawned[0]!.ready();
    await until(() => spawned[0]!.written.length === 1);
    spawned[0]!.reply(1);
    await until(() => r0.settled === 1);
    spawned[0]!.failWrite = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
    const r = track(c.request('insert', { text: 'x' }));
    await until(() => r.settled === 1);
    expect((r.error as InstanceType<typeof HelperError>).code).toBe('helper_unavailable');
    expect(spawned[0]!.killed).toBe(true);
    await tick(10);
    expect(spawned).toHaveLength(1);
  });

  it('an error event on stdin does not crash the process and fails the waiting command', async () => {
    const c = client();
    const r = track(c.request('ping'));
    await until(() => spawned.length === 1);
    spawned[0]!.ready();
    await until(() => spawned[0]!.written.length === 1);
    expect(() => spawned[0]!.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))).not.toThrow();
    await until(() => r.settled === 1);
    expect(r.error).toBeInstanceOf(HelperError);
  });

  it('errors on stdout or stderr do not crash the process', async () => {
    const c = client();
    void c.request('ping').catch(() => undefined);
    await until(() => spawned.length === 1);
    expect(() => spawned[0]!.stdout.emit('error', new Error('read failure'))).not.toThrow();
    expect(() => spawned[0]!.stderr.emit('error', new Error('read failure'))).not.toThrow();
  });

  it('a hung command times out, restarts the helper, fails the other waiting commands and ignores late answers', async () => {
    const c = client();
    const hung = track(c.request('snapshot', {}, 50));
    const other = track(c.request('foreground', {}, 5000));
    await until(() => spawned.length === 1);
    spawned[0]!.ready();
    await until(() => spawned[0]!.written.length === 2);
    await until(() => hung.settled === 1 && other.settled === 1);
    expect((hung.error as InstanceType<typeof HelperError>).code).toBe('timeout');
    expect((other.error as InstanceType<typeof HelperError>).code).toBe('helper_unavailable');
    expect(spawned[0]!.killed).toBe(true);
    // late answers of the old process change nothing
    spawned[0]!.reply(1);
    spawned[0]!.reply(2);
    const next = track(c.request('ping'));
    await until(() => spawned.length === 2);
    expect(c.sessionId).toBe(2);
    spawned[1]!.ready();
    await until(() => spawned[1]!.written.length === 1);
    expect(spawned[1]!.written.map((w) => w.cmd)).toEqual(['ping']);
    spawned[1]!.reply(spawned[1]!.written[0]!.id);
    await until(() => next.settled === 1);
    await tick(20);
    expect([hung.settled, other.settled, next.settled]).toEqual([1, 1, 1]);
    expect(next.error).toBeUndefined();
  });

  it('a duplicate answer settles the command only once', async () => {
    const c = client();
    const r = track(c.request('ping'));
    await until(() => spawned.length === 1);
    spawned[0]!.ready();
    await until(() => spawned[0]!.written.length === 1);
    spawned[0]!.reply(1, { n: 1 });
    spawned[0]!.send({ id: 1, ok: false, error: 'internal' });
    await tick(20);
    expect(r.settled).toBe(1);
    expect(r.value).toMatchObject({ n: 1 });
  });

  it('an error answer becomes a HelperError with the helper code', async () => {
    const c = client();
    const r = track(c.request('insert'));
    await until(() => spawned.length === 1);
    spawned[0]!.ready();
    await until(() => spawned[0]!.written.length === 1);
    spawned[0]!.send({ id: 1, ok: false, error: 'input_blocked', message: 'blocked' });
    await until(() => r.settled === 1);
    expect((r.error as InstanceType<typeof HelperError>).code).toBe('input_blocked');
  });

  it('stop while starting: the request fails, the process is killed and nothing starts again', async () => {
    const c = client();
    const r = track(c.request('ping'));
    await until(() => spawned.length === 1);
    c.stop();
    await until(() => r.settled === 1);
    expect(r.error).toBeInstanceOf(HelperError);
    expect(spawned[0]!.killed).toBe(true);
    // a ready line that still arrives does not revive it
    spawned[0]!.ready();
    const later = track(c.request('ping'));
    await until(() => later.settled === 1);
    expect(later.error).toBeInstanceOf(HelperError);
    expect(spawned).toHaveLength(1);
  });

  it('stop during a request: the request fails once with "stopped", the process is killed', async () => {
    const c = client();
    const r = track(c.request('insert'));
    await until(() => spawned.length === 1);
    spawned[0]!.ready();
    await until(() => spawned[0]!.written.length === 1);
    c.stop();
    await until(() => r.settled === 1);
    expect((r.error as Error).message).toMatch(/stopped/i);
    expect(spawned[0]!.killed).toBe(true);
    spawned[0]!.reply(1);
    await tick(10);
    expect(r.settled).toBe(1);
  });

  it('a request waiting for the helper to start is not idle', async () => {
    const c = client();
    void c.request('ping').catch(() => undefined);
    await until(() => spawned.length === 1);
    expect(c.idle).toBe(false);
    c.stop();
  });

  it('the session id changes with every new process and stays while the process lives', async () => {
    const c = client();
    expect(c.sessionId).toBe(0);
    const a = track(c.request('ping'));
    await until(() => spawned.length === 1);
    spawned[0]!.ready();
    await until(() => spawned[0]!.written.length === 1);
    const first = c.sessionId;
    spawned[0]!.reply(1);
    await until(() => a.settled === 1);
    expect(c.sessionId).toBe(first);
    spawned[0]!.crash();
    await tick(5);
    const b = track(c.request('ping'));
    await until(() => spawned.length === 2);
    expect(c.sessionId).not.toBe(first);
    spawned[1]!.ready();
    await until(() => spawned[1]!.written.length === 1);
    spawned[1]!.reply(spawned[1]!.written[0]!.id);
    await until(() => b.settled === 1);
  });

  it('JSON that is not an object (null, a number, a string, an array) is ignored, not a crash', async () => {
    const c = client();
    const r = track(c.request('ping'));
    await until(() => spawned.length === 1);
    for (const line of ['null', '42', '"text"', '[]', 'not json', '{"id":"1","ok":true}']) spawned[0]!.send(line);
    spawned[0]!.ready();
    await until(() => spawned[0]!.written.length === 1);
    spawned[0]!.reply(1);
    await until(() => r.settled === 1);
    expect(r.error).toBeUndefined();
  });

  it('a line that never ends does not grow without limit: the helper is restarted', async () => {
    const c = client();
    const r = track(c.request('ping', {}, 60_000));
    await until(() => spawned.length === 1);
    spawned[0]!.ready();
    await until(() => spawned[0]!.written.length === 1);
    const chunk = 'x'.repeat(1024 * 1024);
    for (let i = 0; i < 40 && !spawned[0]!.killed; i++) {
      spawned[0]!.stdout.write(chunk);
      await tick(0);
    }
    expect(spawned[0]!.killed).toBe(true);
    await until(() => r.settled === 1);
    expect(r.error).toBeInstanceOf(HelperError);
  });

  it('a large but complete answer still arrives', async () => {
    const c = client();
    const r = track(c.request('moodleRead', {}, 60_000));
    await until(() => spawned.length === 1);
    spawned[0]!.ready();
    await until(() => spawned[0]!.written.length === 1);
    spawned[0]!.reply(1, { tree: 'n'.repeat(5 * 1024 * 1024) });
    await until(() => r.settled === 1, 5000);
    expect((r.value as { tree: string }).tree.length).toBe(5 * 1024 * 1024);
  });

  it('no timer is left after a stop during the start or after a command timeout (fake clock)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const c = client();
    const r = track(c.request('ping', {}, 60_000));
    await vi.advanceTimersByTimeAsync(1);
    c.stop();
    await vi.advanceTimersByTimeAsync(1);
    expect(r.settled).toBe(1);
    expect(vi.getTimerCount()).toBe(0);

    const d = client();
    const h = track(d.request('snapshot', {}, 100));
    await vi.advanceTimersByTimeAsync(1);
    spawned[spawned.length - 1]!.ready();
    await vi.advanceTimersByTimeAsync(150);
    expect(h.settled).toBe(1);
    expect((h.error as InstanceType<typeof HelperError>).code).toBe('timeout');
    await vi.advanceTimersByTimeAsync(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a helper that is not installed fails at once without spawning', async () => {
    const c = new HelperClient(join(tmpdir(), 'no-such-helper.exe'));
    expect(c.available).toBe(false);
    await expect(c.request('ping')).rejects.toBeInstanceOf(HelperError);
    expect(spawned).toHaveLength(0);
  });
});
