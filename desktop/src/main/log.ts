import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A small event log in %APPDATA%\FloatAI\logs. It records what happened (request started, status, duration), never
 * questions, answers, page text, window titles or keys. Known secrets are masked again before writing.
 */
const MAX_BYTES = 512 * 1024;
let file: string | null = null;
const secrets = new Set<string>();

export function initLog(dir: string): string {
  mkdirSync(dir, { recursive: true });
  file = join(dir, 'floatai.log');
  return file;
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
  // Anything shaped like a bearer key is masked even if FloatAI did not know it.
  return out.replace(/\b(sk|rk|pk|gsk|xai|AIza)[-_A-Za-z0-9]{12,}/g, '•••');
}

export function log(message: string): void {
  if (!file) return;
  try {
    try {
      if (statSync(file).size > MAX_BYTES) renameSync(file, `${file}.1`);
    } catch {
      // no log yet
    }
    appendFileSync(file, `${new Date().toISOString()} ${redact(message)}\n`, 'utf8');
  } catch {
    // logging never breaks the app
  }
}
