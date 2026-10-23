// Generates the extension icons as PNG files without any dependencies.
// Design: a rounded blue square holding three stacked "tab" bars, the top one accented.
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'src', 'icons');
const SIZES = [16, 32, 48, 128];
const SS = 4; // supersampling factor per axis

const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Signed-distance test for a rounded rectangle in unit coordinates.
function inRoundRect(x, y, rx, ry, rw, rh, r) {
  const cx = Math.min(Math.max(x, rx + r), rx + rw - r);
  const cy = Math.min(Math.max(y, ry + r), ry + rh - r);
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= r * r && x >= rx && x <= rx + rw && y >= ry && y <= ry + rh;
}

function mix(a, b, t) {
  return a.map((v, i) => Math.round(v + (b[i] - v) * t));
}

function colorAt(x, y) {
  // Returns [r, g, b, a] for a point in unit square space, or null if transparent.
  if (!inRoundRect(x, y, 0.04, 0.04, 0.92, 0.92, 0.22)) return null;
  const bg = mix([37, 99, 235], [20, 184, 166], (x + y) / 2); // blue to teal
  const bars = [
    { y: 0.24, h: 0.14, x: 0.2, w: 0.6, color: [255, 255, 255] },
    { y: 0.44, h: 0.14, x: 0.2, w: 0.6, color: [255, 255, 255, 190] },
    { y: 0.64, h: 0.14, x: 0.2, w: 0.6, color: [255, 255, 255, 120] },
  ];
  for (const bar of bars) {
    if (inRoundRect(x, y, bar.x, bar.y, bar.w, bar.h, bar.h / 2)) {
      const alpha = (bar.color[3] ?? 255) / 255;
      const c = mix(bg, bar.color.slice(0, 3), alpha);
      return [c[0], c[1], c[2], 255];
    }
  }
  return [bg[0], bg[1], bg[2], 255];
}

function render(size) {
  const rgba = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const c = colorAt((px + (sx + 0.5) / SS) / size, (py + (sy + 0.5) / SS) / size);
          if (c) {
            r += c[0]; g += c[1]; b += c[2]; a += 255;
          }
        }
      }
      const n = SS * SS;
      const o = (py * size + px) * 4;
      const cov = a / 255;
      if (cov > 0) {
        rgba[o] = Math.round(r / cov);
        rgba[o + 1] = Math.round(g / cov);
        rgba[o + 2] = Math.round(b / cov);
        rgba[o + 3] = Math.round((a / n));
      }
    }
  }
  return rgba;
}

mkdirSync(outDir, { recursive: true });
for (const size of SIZES) {
  writeFileSync(join(outDir, `icon-${size}.png`), encodePng(size, size, render(size)));
  console.log(`wrote icon-${size}.png`);
}
