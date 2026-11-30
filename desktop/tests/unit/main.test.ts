import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SecretStore, type Encryptor } from '../../src/main/secrets';
import { forgetSecret, initLog, log, redact, rememberSecret } from '../../src/main/log';

/** A reversible stand-in for safeStorage that clearly changes the bytes. */
const fakeEnc = (available = true): Encryptor => ({
  isEncryptionAvailable: () => available,
  encryptString: (s) => Buffer.from(`enc:${Buffer.from(s).toString('hex')}`),
  decryptString: (b) => Buffer.from(b.toString().slice(4), 'hex').toString(),
});

describe('SecretStore', () => {
  it('stores keys per Base URL, encrypted, and deletes them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'floatai-sec-'));
    const file = join(dir, 'secrets.json');
    const a = new SecretStore(file, fakeEnc());
    a.set('https://a/v1', 'key-aaaaaaaa');
    a.set('https://b/v1', 'key-bbbbbbbb');
    expect(readFileSync(file, 'utf8')).not.toContain('key-aaaaaaaa');
    const b = new SecretStore(file, fakeEnc());
    expect(b.get('https://a/v1')).toBe('key-aaaaaaaa');
    expect(b.get('https://c/v1')).toBe('');
    b.delete('https://a/v1');
    expect(new SecretStore(file, fakeEnc()).get('https://a/v1')).toBe('');
    expect(new SecretStore(file, fakeEnc()).get('https://b/v1')).toBe('key-bbbbbbbb');
  });
  it('keeps the key in memory only when Windows encryption is unavailable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'floatai-sec-'));
    const file = join(dir, 'secrets.json');
    const s = new SecretStore(file, fakeEnc(false));
    expect(s.set('https://a/v1', 'key-aaaaaaaa')).toEqual({ persisted: false });
    expect(s.get('https://a/v1')).toBe('key-aaaaaaaa');
    expect(new SecretStore(file, fakeEnc(false)).get('https://a/v1')).toBe('');
  });
});

describe('log', () => {
  it('masks known keys and key-shaped strings', () => {
    rememberSecret('my-secret-value');
    expect(redact('x my-secret-value y')).toBe('x ••• y');
    expect(redact('Bearer sk-proj-ABCDEFGHIJKLMNOP')).toBe('Bearer •••');
    forgetSecret('my-secret-value');
    const dir = mkdtempSync(join(tmpdir(), 'floatai-log-'));
    const file = initLog(dir);
    log('auth sk-abcdefghijklmnop1234');
    expect(readFileSync(file, 'utf8')).not.toContain('sk-abcdefghijklmnop1234');
  });
});
