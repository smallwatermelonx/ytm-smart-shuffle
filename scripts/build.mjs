import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const root = process.cwd();
const distDir = path.join(root, 'dist');
const iconsDir = path.join(distDir, 'icons');

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(iconsDir, { recursive: true });

// Minimal pure-Node PNG generator for original geometric Smart Shuffle icons
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function renderIconPng(size) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  const rCorner = size * 0.22;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter type 0
    for (let x = 0; x < size; x++) {
      const px = rowStart + 1 + x * 4;
      // Rounded-rect SDF
      const dx = Math.max(rCorner - x, 0, x - (size - 1 - rCorner));
      const dy = Math.max(rCorner - y, 0, y - (size - 1 - rCorner));
      const dist = Math.hypot(dx, dy);
      if (dist > rCorner + 0.5) {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
        continue;
      }

      // Deep charcoal background (#141820)
      let R = 20;
      let G = 24;
      let B = 32;
      let A = 255;

      // Normalized coordinates [0..1]
      const nx = x / (size - 1);
      const ny = y / (size - 1);

      // Two crossing diagonal shuffle ribbons + a crisp 4-point sparkle in top-right
      const d1 = Math.abs(ny - (0.72 - 0.44 * nx));
      const d2 = Math.abs(ny - (0.28 + 0.44 * nx));
      const inBand = nx >= 0.18 && nx <= 0.78;
      const stroke = size <= 16 ? 0.085 : 0.068;

      // 4-point sparkle at (0.76, 0.24)
      const sx = Math.abs(nx - 0.76);
      const sy = Math.abs(ny - 0.24);
      const inSparkle =
        (sx < 0.032 && sy < 0.14) ||
        (sy < 0.032 && sx < 0.14) ||
        sx + sy < 0.08;

      if (inSparkle) {
        // Mint-emerald sparkle (#2ee6a6)
        R = 46;
        G = 230;
        B = 166;
      } else if (inBand && d1 < stroke) {
        // Mint-emerald primary ribbon
        R = 46;
        G = 230;
        B = 166;
      } else if (inBand && d2 < stroke) {
        // Crisp white secondary ribbon
        R = 243;
        G = 244;
        B = 246;
      }

      raw[px] = R;
      raw[px + 1] = G;
      raw[px + 2] = B;
      raw[px + 3] = A;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

for (const size of [16, 48, 128]) {
  fs.writeFileSync(path.join(iconsDir, `icon${size}.png`), renderIconPng(size));
}

// Copy static assets
fs.copyFileSync(
  path.join(root, 'public', 'manifest.json'),
  path.join(distDir, 'manifest.json')
);
fs.copyFileSync(
  path.join(root, 'src', 'page', 'page.css'),
  path.join(distDir, 'page.css')
);
fs.copyFileSync(
  path.join(root, 'src', 'popup', 'popup.html'),
  path.join(distDir, 'popup.html')
);
fs.copyFileSync(
  path.join(root, 'src', 'popup', 'popup.css'),
  path.join(distDir, 'popup.css')
);

const commonOptions = {
  bundle: true,
  platform: 'browser',
  target: ['chrome114'],
  sourcemap: false,
  minify: true,
};

await Promise.all([
  esbuild.build({
    ...commonOptions,
    format: 'iife',
    entryPoints: [path.join(root, 'src', 'page', 'index.ts')],
    outfile: path.join(distDir, 'page.js'),
  }),
  esbuild.build({
    ...commonOptions,
    format: 'iife',
    entryPoints: [path.join(root, 'src', 'content', 'bridge.ts')],
    outfile: path.join(distDir, 'content.js'),
  }),
  esbuild.build({
    ...commonOptions,
    format: 'esm',
    entryPoints: [path.join(root, 'src', 'popup', 'popup.ts')],
    outfile: path.join(distDir, 'popup.js'),
  }),
]);

console.log('Built YTM Smart Shuffle Chrome extension -> dist/');
