import { deflateSync } from 'node:zlib';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of buf) c = (CRC_TABLE[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typed = Buffer.concat([Buffer.from(type, 'ascii'), Buffer.from(data)]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed));
  return Buffer.concat([len, typed, crc]);
}

/** Минимальный PNG-кодировщик (RGBA, 8 бит), без зависимостей. */
export function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // глубина
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', new Uint8Array(0)),
  ]);
}

type RGB = [number, number, number];

const mix = (a: RGB, b: RGB, t: number): RGB => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

function inRoundedRect(x: number, y: number, size: number, r: number): boolean {
  const dx = Math.max(r - x, 0, x - (size - r));
  const dy = Math.max(r - y, 0, y - (size - r));
  return dx * dx + dy * dy <= r * r;
}

function inEllipse(x: number, y: number, cx: number, cy: number, rx: number, ry: number): boolean {
  const nx = (x - cx) / rx;
  const ny = (y - cy) / ry;
  return nx * nx + ny * ny <= 1;
}

function inTriangle(px: number, py: number, a: [number, number], b: [number, number], c: [number, number]): boolean {
  const sign = (p1: [number, number], p2: [number, number], p3: [number, number]) =>
    (p1[0] - p3[0]) * (p2[1] - p3[1]) - (p2[0] - p3[0]) * (p1[1] - p3[1]);
  const p: [number, number] = [px, py];
  const d1 = sign(p, a, b);
  const d2 = sign(p, b, c);
  const d3 = sign(p, c, a);
  const neg = d1 < 0 || d2 < 0 || d3 < 0;
  const pos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(neg && pos);
}

/** Значок FloatAI: скруглённый квадрат с градиентом и «всплывающим» облачком с тремя точками. */
export function renderIconPng(size: number): Buffer {
  const S = 4;
  const W = size * S;
  const px = new Uint8Array(size * size * 4);
  const blue: RGB = [91, 141, 239];
  const violet: RGB = [155, 92, 246];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let sy = 0; sy < S; sy++) {
        for (let sx = 0; sx < S; sx++) {
          const fx = x * S + sx + 0.5;
          const fy = y * S + sy + 0.5;
          if (!inRoundedRect(fx, fy, W, W * 0.22)) continue;
          const bg = mix(blue, violet, (fx + fy) / (2 * W));
          let c: RGB = bg;
          const bubble =
            inEllipse(fx, fy, W * 0.5, W * 0.46, W * 0.3, W * 0.23) ||
            inTriangle(fx, fy, [W * 0.3, W * 0.58], [W * 0.24, W * 0.8], [W * 0.46, W * 0.66]);
          if (bubble) {
            c = [255, 255, 255];
            for (const dxk of [0.38, 0.5, 0.62]) {
              if (inEllipse(fx, fy, W * dxk, W * 0.46, W * 0.045, W * 0.045)) c = bg;
            }
          }
          r += c[0];
          g += c[1];
          b += c[2];
          n++;
        }
      }
      const i = (y * size + x) * 4;
      if (n > 0) {
        px[i] = Math.round(r / n);
        px[i + 1] = Math.round(g / n);
        px[i + 2] = Math.round(b / n);
        px[i + 3] = Math.round((255 * n) / (S * S));
      }
    }
  }
  return encodePng(size, size, px);
}
