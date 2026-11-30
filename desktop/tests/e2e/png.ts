import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';

/** A small PNG reader for test assertions: 8-bit RGB/RGBA, not interlaced (what Electron's toPNG writes). */
export interface Pixels { width: number; height: number; at(x: number, y: number): [number, number, number] }

export function decodePng(dataUrl: string): Pixels {
  const m = dataUrl.match(/^data:image\/png;base64,(.+)$/);
  if (!m) throw new Error('not a PNG data URL');
  const buf = Buffer.from(m[1]!, 'base64');
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('bad PNG signature');
  let off = 8, width = 0, height = 0, type = 0;
  const idat: Buffer[] = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off), name = buf.toString('latin1', off + 4, off + 8), body = buf.subarray(off + 8, off + 8 + len);
    if (name === 'IHDR') {
      width = body.readUInt32BE(0); height = body.readUInt32BE(4); type = body[9]!;
      if (body[8] !== 8 || (type !== 2 && type !== 6) || body[12] !== 0) throw new Error('unsupported PNG format');
    } else if (name === 'IDAT') idat.push(body);
    off += 12 + len;
  }
  const bpp = type === 6 ? 4 : 3, stride = width * bpp, raw = inflateSync(Buffer.concat(idat));
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)]!, src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? out[y * stride + i - bpp]! : 0, b = y ? out[(y - 1) * stride + i]! : 0, c = y && i >= bpp ? out[(y - 1) * stride + i - bpp]! : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pred = f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      out[y * stride + i] = (src[i]! + pred) & 255;
    }
  }
  return { width, height, at: (x, y) => { const o = y * stride + x * bpp; return [out[o]!, out[o + 1]!, out[o + 2]!]; } };
}

const palette: Record<string, [number, number, number]> = { red: [220, 40, 40], green: [30, 160, 60], blue: [40, 60, 220], yellow: [230, 200, 30] };
/** The test palette colour that covers the most pixels (at least 5%), or null. */
export function dominantColour(p: Pixels): string | null {
  const counts: Record<string, number> = {};
  for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) {
    const [r, g, b] = p.at(x, y);
    for (const [name, [pr, pg, pb]] of Object.entries(palette)) if (Math.abs(r - pr) + Math.abs(g - pg) + Math.abs(b - pb) < 60) counts[name] = (counts[name] ?? 0) + 1;
  }
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return best && best[1] > p.width * p.height * 0.05 ? best[0] : null;
}
/** Dark pixels inside and on the top and bottom rows: a complete formula has ink inside and blank top and bottom rows. */
export function ink(p: Pixels): { inside: number; border: number } {
  let inside = 0, border = 0;
  for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) {
    const [r, g, b] = p.at(x, y);
    if (r + g + b > 330) continue;
    if (y === 0 || y === p.height - 1) border++; else inside++;
  }
  return { inside, border };
}
export const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
