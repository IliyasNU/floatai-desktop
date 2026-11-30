import { readJsonDetailed, writeJson } from './jsonFile';
import { rememberSecret } from './log';

/** The part of Electron's safeStorage FloatAI needs; tests pass a fake one. */
export interface Encryptor {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

interface SecretsFile {
  version: 1;
  /** Base URL → key encrypted with Windows DPAPI (through safeStorage), base64. */
  keys: Record<string, string>;
}

/** The secrets file exists but could not be read; writing now would drop the keys in it. */
class SecretsUnreadable extends Error {
  constructor(code: string) {
    super(`The key file could not be read (${code})`);
  }
}

/**
 * API keys, each bound to the Base URL it was entered for: a key is never sent to another address. Stored only
 * encrypted; when Windows encryption is unavailable, or the file cannot be written, the key is kept for this run only
 * and `set` says so with `persisted: false`.
 *
 * The file is never rewritten from a failed read: a locked file would otherwise be replaced by one without the other
 * keys. A broken file is moved aside (see readJsonDetailed) and a new one is started.
 */
export class SecretStore {
  /** Base URL → key for this run. An empty string marks a key deleted in this run. */
  private memory = new Map<string, string>();

  constructor(
    private readonly file: string,
    private readonly enc: Encryptor,
  ) {}

  get persistent(): boolean {
    return this.enc.isEncryptionAvailable();
  }

  private load(): SecretsFile {
    const r = readJsonDetailed(this.file);
    if (r.state === 'unreadable') throw new SecretsUnreadable(r.code);
    const raw = (r.state === 'ok' ? r.value : undefined) as Partial<SecretsFile> | undefined;
    const keys: Record<string, string> = {};
    if (raw && raw.version === 1 && raw.keys && typeof raw.keys === 'object') {
      for (const [k, v] of Object.entries(raw.keys)) if (typeof v === 'string') keys[k] = v;
    }
    return { version: 1, keys };
  }

  /** The key for a Base URL, or '' when there is none, it cannot be read now, or it cannot be decrypted. */
  get(baseUrl: string): string {
    const mem = this.memory.get(baseUrl);
    if (mem !== undefined) return mem;
    if (!this.persistent) return '';
    let stored: string | undefined;
    try {
      stored = this.load().keys[baseUrl];
    } catch {
      return '';
    }
    if (!stored) return '';
    try {
      const key = this.enc.decryptString(Buffer.from(stored, 'base64'));
      if (!key) return '';
      this.memory.set(baseUrl, key);
      // The log masks it from now on, also when the key was saved in an earlier run.
      rememberSecret(key);
      return key;
    } catch {
      // A key encrypted for another Windows user or machine. The entry stays in the file; the user can enter a new key.
      return '';
    }
  }

  has(baseUrl: string): boolean {
    return this.get(baseUrl).length > 0;
  }

  set(baseUrl: string, key: string): { persisted: boolean } {
    this.memory.set(baseUrl, key);
    rememberSecret(key);
    if (!this.persistent) return { persisted: false };
    try {
      const data = this.load();
      data.keys[baseUrl] = this.enc.encryptString(key).toString('base64');
      writeJson(this.file, data);
      return { persisted: true };
    } catch {
      return { persisted: false };
    }
  }

  /**
   * Removes the key of one Base URL and keeps the others. The key stops being used at once. Throws when the file
   * could not be read or written, so the caller can tell the user that the key may still be on disk.
   */
  delete(baseUrl: string): void {
    this.memory.set(baseUrl, '');
    const data = this.load();
    if (baseUrl in data.keys) {
      delete data.keys[baseUrl];
      writeJson(this.file, data);
    }
  }
}
