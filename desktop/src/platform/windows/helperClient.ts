import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';

export class HelperError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Time the helper has to say it is ready. */
const STARTUP_TIMEOUT_MS = 5000;
/**
 * Longest line the client keeps from the helper. Large answers (an accessibility tree of a whole page) take a few
 * megabytes; a line longer than this is a broken helper, and it is stopped instead of filling memory.
 */
export const HELPER_MAX_LINE_CHARS = 32 * 1024 * 1024;

interface Pending {
  resolve: (v: Record<string, unknown>) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  session: Session;
}

/** One running helper process. Everything it sends after it was replaced is ignored. */
interface Session {
  proc: ChildProcessWithoutNullStreams;
  epoch: number;
  started: boolean;
  /** Settles the start promise; does nothing after the first call. */
  settleStart: (error?: HelperError) => void;
  startupTimer: ReturnType<typeof setTimeout> | null;
}

/**
 * Talks to FloatAIHelper.exe over its standard input and output: one JSON object per line. No network port, no
 * window messages from other programs. The helper is started on first use and again on the next request after a
 * crash, a hang or a broken pipe.
 *
 * A command is never sent twice: when the helper stops, every command waiting for it fails, because the helper may
 * already have acted on it (for example, typed into a field).
 */
export class HelperClient {
  private session: Session | null = null;
  private ready: Promise<void> | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private stopped = false;
  private epoch = 0;
  /** Requests that wait for the helper to start; they are in progress too. */
  private starting = 0;

  /** Changes with every new helper process; 0 before the first one. */
  get sessionId(): number {
    return this.epoch;
  }

  /** No command is in progress, including commands that wait for the helper to start. */
  get idle(): boolean {
    return this.pending.size === 0 && this.starting === 0;
  }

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
    let proc: ChildProcessWithoutNullStreams;
    try {
      proc = spawn(this.exePath, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      // Nothing was started; the next request tries again.
      this.log(`helper not started: ${(e as { code?: string }).code ?? 'error'}`);
      return Promise.reject(new HelperError('helper_unavailable', 'Helper could not be started'));
    }
    let settleStart: Session['settleStart'] = () => undefined;
    const ready = new Promise<void>((resolve, reject) => {
      let done = false;
      settleStart = (error) => {
        if (done) return;
        done = true;
        if (error) reject(error);
        else resolve();
      };
    });
    const session: Session = { proc, epoch: ++this.epoch, started: false, settleStart, startupTimer: null };
    this.session = session;
    this.ready = ready;
    session.startupTimer = setTimeout(() => this.end(session, 'startup timeout', 'Helper did not start'), STARTUP_TIMEOUT_MS);

    proc.on('error', (e) => this.end(session, `process error ${(e as { code?: string }).code ?? ''}`.trim(), 'Helper stopped'));
    proc.on('exit', (code) => this.end(session, `exit ${code}`, 'Helper stopped'));
    // A broken pipe is reported as an 'error' event too; without these handlers it would crash the app.
    proc.stdin.on('error', () => this.end(session, 'stdin error', 'Helper stopped'));
    proc.stdout.on('error', () => this.end(session, 'stdout error', 'Helper stopped'));
    proc.stderr.on('error', () => undefined);
    proc.stderr.on('data', () => undefined);

    const decoder = new StringDecoder('utf8');
    let buffer = '';
    proc.stdout.on('data', (chunk: Buffer | string) => {
      if (this.session !== session) return;
      buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk);
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).replace(/\r$/, '');
        buffer = buffer.slice(nl + 1);
        this.onLine(session, line);
        if (this.session !== session) return;
      }
      if (buffer.length > HELPER_MAX_LINE_CHARS) {
        buffer = '';
        this.end(session, 'answer line too long', 'Helper sent an answer that is too large');
      }
    });
    // A request that waits for the start must not see an unhandled rejection if nobody else awaits this promise.
    ready.catch(() => undefined);
    return ready;
  }

  private onLine(session: Session, line: string): void {
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    // Only JSON objects are messages; anything else (null, numbers, arrays) is ignored.
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
    const m = msg as Record<string, unknown>;
    if (!session.started && m.ready === true) {
      session.started = true;
      if (session.startupTimer) clearTimeout(session.startupTimer);
      session.startupTimer = null;
      session.settleStart();
      return;
    }
    const id = typeof m.id === 'number' ? m.id : -1;
    const p = this.pending.get(id);
    if (!p || p.session !== session) return;
    this.pending.delete(id);
    clearTimeout(p.timer);
    if (m.ok === true) p.resolve(m);
    else p.reject(new HelperError(String(m.error ?? 'internal'), String(m.message ?? 'Helper error')));
  }

  /**
   * Ends one helper process: its waiting commands fail with `message`, its start fails if it had not started, and
   * the process is killed. Safe to call more than once and for a process that was already replaced.
   */
  private end(session: Session, why: string, message: string): void {
    if (session.startupTimer) clearTimeout(session.startupTimer);
    session.startupTimer = null;
    const current = this.session === session;
    if (current) {
      this.log(`helper stopped: ${why}`);
      this.session = null;
      this.ready = null;
    }
    session.settleStart(new HelperError('helper_unavailable', why === 'startup timeout' ? 'Helper did not start' : message));
    for (const [id, p] of this.pending) {
      if (p.session !== session) continue;
      this.pending.delete(id);
      clearTimeout(p.timer);
      p.reject(new HelperError('helper_unavailable', message));
    }
    if (current) {
      try {
        session.proc.kill();
      } catch {
        // already gone
      }
    }
  }

  async request<T = Record<string, unknown>>(cmd: string, args: Record<string, unknown> = {}, timeoutMs = 5000): Promise<T> {
    if (this.stopped) throw new HelperError('helper_unavailable', 'Helper stopped');
    this.starting++;
    try {
      await this.start();
    } finally {
      this.starting--;
    }
    const session = this.session;
    if (this.stopped || !session) throw new HelperError('helper_unavailable', 'Helper stopped');
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        reject(new HelperError('timeout', `Helper did not answer ${cmd}`));
        // A stuck helper (for example, a hung UI Automation call) is replaced; the next request starts a new one.
        this.end(session, `timeout in ${cmd}`, 'Helper restarted; repeat the action');
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: Record<string, unknown>) => void, reject, timer, session });
      try {
        session.proc.stdin.write(`${JSON.stringify({ ...args, id, cmd })}\n`, (error) => {
          if (error) this.end(session, 'write failed', 'Helper restarted; repeat the action');
        });
      } catch {
        this.end(session, 'write failed', 'Helper restarted; repeat the action');
      }
    });
  }

  stop(): void {
    this.stopped = true;
    if (this.session) this.end(this.session, 'stopped', 'Helper stopped');
  }
}
