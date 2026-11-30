import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A small event log in %APPDATA%\FloatAI\logs. It records what happened (request started, status, duration), never
 * questions, answers, page text, window titles or keys. Known secrets and anything shaped like a key or an
 * Authorization header are masked again before writing.
 *
 * Size: one entry is at most MAX_ENTRY_CHARS characters on one line; the file is moved to `floatai.log.1` when it
 * passes MAX_BYTES, so the log takes at most about 2 × MAX_BYTES.
 */
const MAX_BYTES = 512 * 1024;
const MAX_ENTRY_CHARS = 2000;
let file: string | null = null;
const secrets = new Set<string>();

/** Starts logging into `dir`. Never throws: without a usable folder the app runs without a log. */
export function initLog(dir: string): string {
  const path = join(dir, 'floatai.log');
  try {
    mkdirSync(dir, { recursive: true });
    file = path;
  } catch {
    file = null;
  }
  return path;
}

export function rememberSecret(s: string): void {
  if (s.length >= 6) secrets.add(s);
}

export function forgetSecret(s: string): void {
  secrets.delete(s);
}

export function redact(text: string): string {
  let out = text;
  for (const s of secrets) out = out.split(s).join('•••');
  return (
    out
      // an Authorization header or a bearer token, whatever the token looks like
      .replace(/(authorization["']?\s*[:=]\s*["']?)(bearer\s+)?[^\s"',}]+/gi, '$1$2•••')
      .replace(/\bbearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, 'Bearer •••')
      // anything shaped like a provider key, even if FloatAI did not know it
      .replace(/\b(sk|rk|pk|gsk|xai|AIza)[-_A-Za-z0-9]{12,}/g, '•••')
  );
}

/** CR, LF and the Unicode line and paragraph separators. Built from code points so no tool can turn them into text. */
const LINE_BREAKS = new RegExp(`[${String.fromCharCode(10, 13, 0x2028, 0x2029)}]+`, 'g');
/** Other C0 control characters and DEL; tab is kept. */
const CONTROL = new RegExp(
  `[${String.fromCharCode(0)}-${String.fromCharCode(8)}${String.fromCharCode(11, 12)}${String.fromCharCode(14)}-${String.fromCharCode(31)}${String.fromCharCode(127)}]`,
  'g',
);
const RETURN_MARK = String.fromCharCode(0x23ce);

/** One line per event: line breaks would let a message look like several log entries. */
function oneLine(message: string): string {
  const flat = message.replace(LINE_BREAKS, ' ' + RETURN_MARK + ' ').replace(CONTROL, ' ');
  return flat.length > MAX_ENTRY_CHARS ? `${flat.slice(0, MAX_ENTRY_CHARS)}… [${flat.length - MAX_ENTRY_CHARS} chars cut]` : flat;
}

export function log(message: string): void {
  if (!file) return;
  try {
    try {
      if (statSync(file).size > MAX_BYTES) renameSync(file, `${file}.1`);
    } catch {
      // no log yet
    }
    // masked before shortening, so a cut cannot leave the start of a key behind
    appendFileSync(file, `${new Date().toISOString()} ${oneLine(redact(message))}\n`, 'utf8');
  } catch {
    // logging never breaks the app
  }
}
