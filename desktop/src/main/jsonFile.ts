import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';

/** Errors Windows gives for a file another program holds for a moment (antivirus, indexer, sync tools). */
const TRANSIENT = new Set(['EBUSY', 'EPERM', 'EACCES', 'EAGAIN']);
const READ_ATTEMPTS = 5;
const RENAME_ATTEMPTS = 10;
const RETRY_PAUSE_MS = 40;

function pause(ms: number): void {
  // Synchronous on purpose: the callers are synchronous and run rarely (load at start, save after a change).
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const codeOf = (e: unknown): string => (e && typeof e === 'object' && typeof (e as { code?: unknown }).code === 'string' ? (e as { code: string }).code : '');

export type JsonRead =
  | { state: 'missing' }
  | { state: 'ok'; value: unknown }
  /** Not valid JSON. The file was moved aside (`movedTo`) so the next save does not overwrite the only copy. */
  | { state: 'corrupt'; movedTo: string | null }
  /** The file exists but could not be read (locked, no access). It was left where it is. */
  | { state: 'unreadable'; code: string };

/** Reads a JSON file and says what happened. Retries a file that is locked for a moment. */
export function readJsonDetailed(file: string): JsonRead {
  let text: string | null = null;
  let lastCode = '';
  for (let attempt = 0; attempt < READ_ATTEMPTS && text === null; attempt++) {
    try {
      text = readFileSync(file, 'utf8');
    } catch (e) {
      lastCode = codeOf(e);
      if (lastCode === 'ENOENT') return { state: 'missing' };
      if (!TRANSIENT.has(lastCode)) break;
      pause(RETRY_PAUSE_MS * (attempt + 1));
    }
  }
  if (text === null) return { state: 'unreadable', code: lastCode || 'unknown' };
  try {
    return { state: 'ok', value: JSON.parse(text.trimStart()) as unknown };
  } catch {
    // Every broken copy gets its own name, so a second failure does not replace the first one.
    const movedTo = `${file}.${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}.bad`;
    try {
      renameSync(file, movedTo);
      return { state: 'corrupt', movedTo };
    } catch {
      return { state: 'corrupt', movedTo: null };
    }
  }
}

/**
 * Reads JSON, or returns undefined if the file is missing, broken (moved aside as `<name>.<time>.bad`) or cannot be
 * read (left in place). Use readJsonDetailed to tell these apart.
 */
export function readJson(file: string): unknown {
  const r = readJsonDetailed(file);
  return r.state === 'ok' ? r.value : undefined;
}

/**
 * Writes through a temporary file that is flushed to disk and then renamed over the target, so a crash or a power
 * loss leaves either the old or the new file, never half of one. A rename refused for a moment is retried. On failure
 * the previous file is untouched, the temporary file is removed and the error is thrown.
 */
export function writeJson(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  const data = Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
  try {
    const fd = openSync(tmp, 'w', 0o600);
    try {
      let offset = 0;
      while (offset < data.length) offset += writeSync(fd, data, offset, data.length - offset);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(tmp, file);
        return;
      } catch (e) {
        if (attempt + 1 >= RENAME_ATTEMPTS || !TRANSIENT.has(codeOf(e))) throw e;
        pause(RETRY_PAUSE_MS * (attempt + 1));
      }
    }
  } catch (e) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      // the error below matters more
    }
    throw e;
  }
}
