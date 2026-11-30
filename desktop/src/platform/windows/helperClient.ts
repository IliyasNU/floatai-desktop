import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';

export class HelperError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

interface Pending {
  resolve: (v: Record<string, unknown>) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  proc: ChildProcessWithoutNullStreams;
}

/**
 * Talks to FloatAIHelper.exe over its standard input and output: one JSON object per line. No network port, no
 * window messages from other programs. The helper is started on first use and again after a crash.
 */
export class HelperClient {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private ready: Promise<void> | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private stopped = false;
  private epoch = 0;

  get sessionId(): number { return this.epoch; }
  get idle(): boolean { return this.pending.size === 0; }

  constructor(
    private readonly exePath: string,
    private readonly log: (msg: string) => void = () => undefined,
  ) {}

  get available(): boolean {
    return process.platform === 'win32' && existsSync(this.exePath);
  }

  private start(): Promise<void> {
    if (this.ready) return this.ready;
    if (!this.available) return Promise.reject(new HelperError('helper_unavailable', 'Helper not found'));
    this.ready = new Promise<void>((resolve, reject) => {
      const proc = spawn(this.exePath, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      this.proc = proc;
      this.epoch++;
      let started = false;
      const startupTimer = setTimeout(() => { fail('startup timeout'); proc.kill(); }, 5000);
      const fail = (why: string): void => {
        clearTimeout(startupTimer);
        this.log(`helper stopped: ${why}`);
        if (this.proc === proc) {
          this.proc = null;
          this.ready = null;
        }
        for (const [id, p] of this.pending) {
          if (p.proc !== proc) continue;
          clearTimeout(p.timer);
          this.pending.delete(id);
          p.reject(new HelperError('helper_unavailable', 'Helper stopped'));
        }
        if (!started) reject(new HelperError('helper_unavailable', why));
      };
      proc.on('error', (e) => fail(e.message));
      proc.on('exit', (code) => fail(`exit ${code}`));
      proc.stderr.on('data', () => undefined);
      const rl = createInterface({ input: proc.stdout });
      rl.on('line', (line) => {
        if (this.proc !== proc) return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(line) as Record<string, unknown>;
        } catch {
          return;
        }
        if (!started && msg.ready === true) {
          clearTimeout(startupTimer);
          started = true;
          resolve();
          return;
        }
        const id = typeof msg.id === 'number' ? msg.id : -1;
        const p = this.pending.get(id);
        if (!p || p.proc !== proc) return;
        this.pending.delete(id);
        clearTimeout(p.timer);
        if (msg.ok === true) p.resolve(msg);
        else p.reject(new HelperError(String(msg.error ?? 'internal'), String(msg.message ?? 'Helper error')));
      });
    });
    return this.ready;
  }

  async request<T = Record<string, unknown>>(cmd: string, args: Record<string, unknown> = {}, timeoutMs = 5000): Promise<T> {
    if (this.stopped) throw new HelperError('helper_unavailable', 'Helper stopped');
    await this.start();
    const proc = this.proc;
    if (!proc) throw new HelperError('helper_unavailable', 'Helper stopped');
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new HelperError('timeout', `Helper did not answer ${cmd}`));
        // A stuck helper (for example, a hung UI Automation call) is replaced on the next request.
        if (this.proc === proc) this.restart();
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: Record<string, unknown>) => void, reject, timer, proc });
      proc.stdin.write(`${JSON.stringify({ ...args, id, cmd })}\n`, (error) => {
        if (error && this.proc === proc) this.restart();
      });
    });
  }

  private restart(): void {
    const proc = this.proc;
    this.proc = null;
    this.ready = null;
    for (const [id, p] of this.pending) {
      if (p.proc !== proc) continue;
      this.pending.delete(id);
      clearTimeout(p.timer);
      p.reject(new HelperError('helper_unavailable', 'Helper restarted; repeat the action'));
    }
    proc?.kill();
  }

  stop(): void {
    this.stopped = true;
    this.restart();
  }
}
