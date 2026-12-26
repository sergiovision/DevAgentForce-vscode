// Draws media/icon.png (128x128): a rounded tile with a prompt chevron and cursor.
// Kept as a script so the icon is reproducible and original.
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const N = 128;
const px = Buffer.alloc(N * N * 4);
const set = (x, y, [r, g, b, a]) => {
  if (x < 0 || y < 0 || x >= N || y >= N) return;
  const i = (y * N + x) * 4;
  const A = a / 255;
  px[i] = Math.round(r * A + px[i] * (1 - A));
  px[i + 1] = Math.round(g * A + px[i + 1] * (1 - A));
  px[i + 2] = Math.round(b * A + px[i + 2] * (1 - A));
  px[i + 3] = Math.max(px[i + 3], a);
};
const R = 24;
for (let y = 0; y < N; y++)
  for (let x = 0; x < N; x++) {
    const cx = Math.min(Math.max(x, R), N - 1 - R);
    const cy = Math.min(Math.max(y, R), N - 1 - R);
    const d = Math.hypot(x - cx, y - cy);
    if (d > R + 0.5) continue;
    const t = (x + y) / (2 * N);
    const a = d > R - 0.5 ? Math.round(255 * (R + 0.5 - d)) : 255;
    set(x, y, [Math.round(28 + 40 * t), Math.round(64 + 90 * t), Math.round(160 + 70 * t), a]);
  }
// distance from point to segment, for anti-aliased strokes
const seg = (x0, y0, x1, y1, w, color) => {
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const dx = x1 - x0, dy = y1 - y0;
      const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy)));
      const d = Math.hypot(x - (x0 + t * dx), y - (y0 + t * dy));
      if (d < w / 2 + 0.5) set(x, y, [...color, Math.round(255 * Math.min(1, w / 2 + 0.5 - d))]);
    }
};
const white = [255, 255, 255];
seg(34, 40, 62, 64, 12, white);
seg(62, 64, 34, 88, 12, white);
seg(72, 88, 96, 88, 12, [255, 214, 102]);

const raw = Buffer.alloc((N * 4 + 1) * N);
for (let y = 0; y < N; y++) px.copy(raw, y * (N * 4 + 1) + 1, y * N * 4, (y + 1) * N * 4);
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(N, 0);
ihdr.writeUInt32BE(N, 4);
ihdr[8] = 8;
ihdr[9] = 6;
writeFileSync(
  'media/icon.png',
  Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]),
);
console.log('media/icon.png written');
