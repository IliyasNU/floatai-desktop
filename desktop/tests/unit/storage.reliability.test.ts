/**
 * Reliability of settings files, key storage and the event log under file system faults. Faults are injected by a
 * wrapper around node:fs (a locked file, a failing rename, a failing write). Only temporary folders are used.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as realFs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const faults = vi.hoisted(() => ({
  /** path → number of reads that fail with EBUSY */
  read: new Map<string, number>(),
  /** target path → number of renames onto it that fail with EPERM */
  rename: new Map<string, number>(),
  /** path suffix → write fails */
  writeFails: false,
}));

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  const busy = (code: string) => Object.assign(new Error(`${code}: simulated`), { code });
  return {
    ...fs,
    readFileSync: ((p: realFs.PathOrFileDescriptor, ...rest: unknown[]) => {
      const n = faults.read.get(String(p)) ?? 0;
      if (n > 0) {
        faults.read.set(String(p), n - 1);
        throw busy('EBUSY');
      }
      return (fs.readFileSync as (...a: unknown[]) => unknown)(p, ...rest);
    }) as typeof fs.readFileSync,
    renameSync: ((from: realFs.PathLike, to: realFs.PathLike) => {
      const n = faults.rename.get(String(to)) ?? 0;
      if (n > 0) {
        faults.rename.set(String(to), n - 1);
        throw busy('EPERM');
      }
      return fs.renameSync(from, to);
    }) as typeof fs.renameSync,
    writeFileSync: ((p: realFs.PathOrFileDescriptor, ...rest: unknown[]) => {
      if (faults.writeFails) throw busy('ENOSPC');
      return (fs.writeFileSync as (...a: unknown[]) => unknown)(p, ...rest);
    }) as typeof fs.writeFileSync,
    writeSync: ((fd: number, ...rest: unknown[]) => {
      if (faults.writeFails) throw busy('ENOSPC');
      return (fs.writeSync as (...a: unknown[]) => unknown)(fd, ...rest);
    }) as typeof fs.writeSync,
  };
});

const { readJson, writeJson } = await import('../../src/main/jsonFile');
const { SecretStore } = await import('../../src/main/secrets');
const { initLog, log, redact, rememberSecret, forgetSecret } = await import('../../src/main/log');

const dir = () => realFs.mkdtempSync(join(tmpdir(), 'floatai-rel-'));
const enc = (available = true, broken = false) => ({
  isEncryptionAvailable: () => available,
  encryptString: (s: string) => Buffer.from(`enc:${Buffer.from(s).toString('hex')}`),
  decryptString: (b: Buffer) => {
    if (broken) throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString.');
    return Buffer.from(b.toString().slice(4), 'hex').toString();
  },
});

beforeEach(() => {
  faults.read.clear();
  faults.rename.clear();
  faults.writeFails = false;
});

describe('jsonFile', () => {
  it('does not treat a locked file as broken: the file is kept where it is', () => {
    const d = dir();
    const f = join(d, 'settings.json');
    realFs.writeFileSync(f, '{"model":"keep"}');
    faults.read.set(f, 100);
    readJson(f);
    expect(realFs.existsSync(f)).toBe(true);
    expect(realFs.readdirSync(d).filter((n) => n.includes('.bad'))).toEqual([]);
  });

  it('reads a file that is locked only for a moment', () => {
    const d = dir();
    const f = join(d, 'settings.json');
    realFs.writeFileSync(f, '{"model":"keep"}');
    faults.read.set(f, 2);
    expect(readJson(f)).toEqual({ model: 'keep' });
  });

  it('moves a broken file aside without overwriting an earlier broken copy', () => {
    const d = dir();
    const f = join(d, 'settings.json');
    realFs.writeFileSync(f, '{broken 1');
    expect(readJson(f)).toBeUndefined();
    realFs.writeFileSync(f, '{broken 2');
    expect(readJson(f)).toBeUndefined();
    const bad = realFs.readdirSync(d).filter((n) => n.includes('.bad'));
    expect(bad).toHaveLength(2);
    const contents = bad.map((n) => realFs.readFileSync(join(d, n), 'utf8')).sort();
    expect(contents).toEqual(['{broken 1', '{broken 2']);
  });

  it('retries a rename that Windows refuses for a moment (antivirus, indexer)', () => {
    const d = dir();
    const f = join(d, 'settings.json');
    writeJson(f, { v: 1 });
    faults.rename.set(f, 3);
    writeJson(f, { v: 2 });
    expect(JSON.parse(realFs.readFileSync(f, 'utf8'))).toEqual({ v: 2 });
  });

  it('keeps the previous file and leaves no temporary file when the write fails', () => {
    const d = dir();
    const f = join(d, 'settings.json');
    writeJson(f, { v: 1 });
    faults.writeFails = true;
    expect(() => writeJson(f, { v: 2 })).toThrow();
    faults.writeFails = false;
    expect(JSON.parse(realFs.readFileSync(f, 'utf8'))).toEqual({ v: 1 });
    expect(realFs.readdirSync(d)).toEqual(['settings.json']);
  });

  it('keeps the previous file and leaves no temporary file when the rename keeps failing', () => {
    const d = dir();
    const f = join(d, 'settings.json');
    writeJson(f, { v: 1 });
    faults.rename.set(f, 1000);
    expect(() => writeJson(f, { v: 2 })).toThrow();
    faults.rename.clear();
    expect(JSON.parse(realFs.readFileSync(f, 'utf8'))).toEqual({ v: 1 });
    expect(realFs.readdirSync(d)).toEqual(['settings.json']);
  });
});

describe('SecretStore', () => {
  it('never drops other keys when the file is locked during a save', () => {
    const d = dir();
    const f = join(d, 'secrets.json');
    new SecretStore(f, enc()).set('https://a/v1', 'key-aaaaaaaa');
    const s = new SecretStore(f, enc());
    faults.read.set(f, 100);
    const r = s.set('https://b/v1', 'key-bbbbbbbb');
    faults.read.clear();
    expect(r.persisted).toBe(false);
    const after = new SecretStore(f, enc());
    expect(after.get('https://a/v1')).toBe('key-aaaaaaaa');
    // the new key still works for this run
    expect(s.get('https://b/v1')).toBe('key-bbbbbbbb');
  });

  it('reports a save that could not be written as not persisted, and keeps the earlier file', () => {
    const d = dir();
    const f = join(d, 'secrets.json');
    const s = new SecretStore(f, enc());
    s.set('https://a/v1', 'key-aaaaaaaa');
    faults.writeFails = true;
    expect(s.set('https://b/v1', 'key-bbbbbbbb')).toEqual({ persisted: false });
    faults.writeFails = false;
    expect(new SecretStore(f, enc()).get('https://a/v1')).toBe('key-aaaaaaaa');
  });

  it('a key that cannot be decrypted reads as no key and does not remove the other keys', () => {
    const d = dir();
    const f = join(d, 'secrets.json');
    new SecretStore(f, enc()).set('https://a/v1', 'key-aaaaaaaa');
    const broken = new SecretStore(f, enc(true, true));
    expect(broken.get('https://a/v1')).toBe('');
    expect(broken.has('https://a/v1')).toBe(false);
    // saving another key keeps the undecryptable entry for a later, working session
    new SecretStore(f, enc()).set('https://b/v1', 'key-bbbbbbbb');
    expect(new SecretStore(f, enc()).get('https://a/v1')).toBe('key-aaaaaaaa');
  });

  it('deletes one key and keeps the others', () => {
    const d = dir();
    const f = join(d, 'secrets.json');
    const s = new SecretStore(f, enc());
    s.set('https://a/v1', 'key-aaaaaaaa');
    s.set('https://b/v1', 'key-bbbbbbbb');
    s.delete('https://a/v1');
    const after = new SecretStore(f, enc());
    expect(after.get('https://a/v1')).toBe('');
    expect(after.get('https://b/v1')).toBe('key-bbbbbbbb');
  });

  it('a delete that cannot reach the file fails loudly, and the key is no longer used in this run', () => {
    const d = dir();
    const f = join(d, 'secrets.json');
    const s = new SecretStore(f, enc());
    s.set('https://a/v1', 'key-aaaaaaaa');
    faults.read.set(f, 100);
    expect(() => s.delete('https://a/v1')).toThrow();
    faults.read.clear();
    expect(s.get('https://a/v1')).toBe('');
    // nothing was moved aside or lost; the user can delete again
    expect(realFs.readdirSync(d)).toEqual(['secrets.json']);
    s.delete('https://a/v1');
    expect(new SecretStore(f, enc()).get('https://a/v1')).toBe('');
  });

  it('writes no key in clear text, also not in a temporary file', () => {
    const d = dir();
    const f = join(d, 'secrets.json');
    new SecretStore(f, enc()).set('https://a/v1', 'key-PLAINTEXT-9999');
    for (const n of realFs.readdirSync(d)) expect(realFs.readFileSync(join(d, n), 'utf8')).not.toContain('key-PLAINTEXT-9999');
  });

  it('keeps a broken secrets file aside instead of deleting it', () => {
    const d = dir();
    const f = join(d, 'secrets.json');
    realFs.writeFileSync(f, '{"version":1,"keys":{"https://a/v1":"ZW5j');
    const s = new SecretStore(f, enc());
    expect(s.get('https://a/v1')).toBe('');
    s.set('https://b/v1', 'key-bbbbbbbb');
    expect(realFs.readdirSync(d).some((n) => n.includes('.bad'))).toBe(true);
  });
});

describe('log', () => {
  it('keeps one event on one line, so a message cannot forge another log line', () => {
    const d = dir();
    const file = initLog(d);
    log('event one\n2026-01-01T00:00:00.000Z forged line\r\nthird');
    const lines = realFs.readFileSync(file, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(1);
  });

  it('masks Authorization headers and bearer tokens of any shape', () => {
    expect(redact('Authorization: Bearer abc.def-123_456XYZ')).not.toContain('abc.def-123_456XYZ');
    expect(redact('headers {"authorization":"Bearer 0123456789abcdef0123"}')).not.toContain('0123456789abcdef0123');
  });

  it('masks a key the store decrypted, even if the app never registered it', () => {
    const d = dir();
    const f = join(d, 'secrets.json');
    new SecretStore(f, enc()).set('https://a/v1', 'mistralstylekey0123456789abcdef');
    forgetSecret('mistralstylekey0123456789abcdef');
    new SecretStore(f, enc()).get('https://a/v1');
    expect(redact('echo mistralstylekey0123456789abcdef')).toBe('echo •••');
  });

  it('bounds one entry and the files: at most two files of the size limit', () => {
    const d = dir();
    const file = initLog(d);
    rememberSecret('unused-secret-value');
    log('x'.repeat(100_000));
    expect(realFs.statSync(file).size).toBeLessThan(5000);
    for (let i = 0; i < 2000; i++) log(`event ${i} ${'y'.repeat(500)}`);
    const names = realFs.readdirSync(d).sort();
    expect(names).toEqual(['floatai.log', 'floatai.log.1']);
    for (const n of names) expect(realFs.statSync(join(d, n)).size).toBeLessThanOrEqual(512 * 1024 + 4096);
  });

  it('never throws, even when the log folder cannot be created', () => {
    const d = dir();
    const blocker = join(d, 'not-a-folder');
    realFs.writeFileSync(blocker, '');
    expect(() => initLog(join(blocker, 'logs'))).not.toThrow();
    expect(() => log('after a failed init')).not.toThrow();
  });
});
