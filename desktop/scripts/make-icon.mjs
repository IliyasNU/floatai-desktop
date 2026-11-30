// Draws the FloatAI icon (a blue rounded square with a white "F") and writes PNG files. Run once; outputs are committed.
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function crc32(buf) {
  let c;
  const table = [];
  for (let n = 0; n < 256; n++) {
    c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  let crc = 0xffffffff;
  for (const b of buf) crc = table[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function png(size) {
  const px = Buffer.alloc(size * size * 4);
  const s = size / 256;
  const r = 56 * s;
  // supersampled coverage for smooth edges
  const inside = (x, y) => {
    const m = 8 * s;
    const lo = m + r;
    const hi = size - m - r;
    const cx = Math.min(Math.max(x, lo), hi);
    const cy = Math.min(Math.max(y, lo), hi);
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r && x >= m && y >= m && x <= size - m && y <= size - m;
  };
  const letter = (x, y) => {
    const u = x / s;
    const v = y / s;
    const stem = u >= 84 && u <= 120 && v >= 60 && v <= 196;
    const top = u >= 84 && u <= 180 && v >= 60 && v <= 94;
    const mid = u >= 84 && u <= 160 && v >= 114 && v <= 146;
    const dot = (u - 176) ** 2 + (v - 180) ** 2 <= 18 ** 2;
    return stem || top || mid || dot;
  };
  const N = 4;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let bg = 0;
      let fg = 0;
      for (let sy = 0; sy < N; sy++) {
        for (let sx = 0; sx < N; sx++) {
          const fx = x + (sx + 0.5) / N;
          const fy = y + (sy + 0.5) / N;
          if (inside(fx, fy)) {
            bg++;
            if (letter(fx, fy)) fg++;
          }
        }
      }
      const a = bg / (N * N);
      const f = bg ? fg / bg : 0;
      const t = y / size;
      const R = Math.round((0x3f + (0x2a - 0x3f) * t) * (1 - f) + 255 * f);
      const G = Math.round((0x8f + (0x5c - 0x8f) * t) * (1 - f) + 255 * f);
      const B = Math.round((0xff + (0xe0 - 0xff) * t) * (1 - f) + 255 * f);
      const i = (y * size + x) * 4;
      px[i] = R;
      px[i + 1] = G;
      px[i + 2] = B;
      px[i + 3] = Math.round(a * 255);
    }
  }
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** A Windows .ico that holds PNG images (supported since Windows Vista). */
function ico(sizes) {
  const images = sizes.map((n) => png(n));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const entries = [];
  let offset = 6 + 16 * images.length;
  images.forEach((img, i) => {
    const e = Buffer.alloc(16);
    const n = sizes[i];
    e[0] = n >= 256 ? 0 : n;
    e[1] = n >= 256 ? 0 : n;
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(img.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += img.length;
    entries.push(e);
  });
  return Buffer.concat([header, ...entries, ...images]);
}

mkdirSync(join(root, 'assets'), { recursive: true });
mkdirSync(join(root, 'build'), { recursive: true });
writeFileSync(join(root, 'assets', 'icon-256.png'), png(256));
writeFileSync(join(root, 'build', 'icon.ico'), ico([16, 24, 32, 48, 64, 128, 256]));
console.log('Wrote assets/icon-256.png and build/icon.ico');
