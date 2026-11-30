import { readJson, writeJson } from './jsonFile';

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

/**
 * API keys, each bound to the Base URL it was entered for: a key is never sent to another address. Stored only
 * encrypted; when Windows encryption is unavailable, nothing is written and the key is kept for this run only.
 */
export class SecretStore {
  private memory = new Map<string, string>();

  constructor(
    private readonly file: string,
    private readonly enc: Encryptor,
  ) {}

  get persistent(): boolean {
    return this.enc.isEncryptionAvailable();
  }

  private load(): SecretsFile {
    const raw = readJson(this.file) as Partial<SecretsFile> | undefined;
    const keys: Record<string, string> = {};
    if (raw && raw.version === 1 && raw.keys && typeof raw.keys === 'object') {
      for (const [k, v] of Object.entries(raw.keys)) if (typeof v === 'string') keys[k] = v;
    }
    return { version: 1, keys };
  }

  get(baseUrl: string): string {
    const mem = this.memory.get(baseUrl);
    if (mem !== undefined) return mem;
    const stored = this.load().keys[baseUrl];
    if (!stored || !this.persistent) return '';
    try {
      const key = this.enc.decryptString(Buffer.from(stored, 'base64'));
      this.memory.set(baseUrl, key);
      return key;
    } catch {
      return '';
    }
  }

  has(baseUrl: string): boolean {
    return this.get(baseUrl).length > 0;
  }

  set(baseUrl: string, key: string): { persisted: boolean } {
    this.memory.set(baseUrl, key);
    if (!this.persistent) return { persisted: false };
    const data = this.load();
    data.keys[baseUrl] = this.enc.encryptString(key).toString('base64');
    writeJson(this.file, data);
    return { persisted: true };
  }

  delete(baseUrl: string): void {
    this.memory.delete(baseUrl);
    const data = this.load();
    if (baseUrl in data.keys) {
      delete data.keys[baseUrl];
      writeJson(this.file, data);
    }
  }
}
