import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { generateKeyPairSync } from 'node:crypto';
import { join } from 'node:path';

/**
 * Публичный ключ в манифесте фиксирует ID распакованного расширения,
 * поэтому он не зависит от папки, из которой загружена сборка.
 * Приватная часть для Load unpacked не нужна и не сохраняется.
 */
export function loadOrCreatePublicKey(root: string): string {
  const file = join(root, 'extension-key.pub');
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const der = publicKey.export({ type: 'spki', format: 'der' });
  const b64 = Buffer.from(der).toString('base64');
  writeFileSync(file, `${b64}\n`);
  return b64;
}
