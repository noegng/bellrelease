// Deterministic high-contrast, heavily textured 1920×1080 RGB 8-bit PNG generator
// for the second Full HD benchmark (visually and statistically distinct from NASA Aldrin).
// Output stays under `out/` (gitignored); keep this script + pinned SHA-256 hashes in git.
// Usage: node scripts/hd-gen-second-photo.ts [--out out/hd-second/contrast-texture-1920x1080.png]
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { encodePng } from '../../scripts/lib/png.ts';
import { OUT_DIR } from '../src/paths.ts';
import { decodePngRgb } from '../src/png.ts';

const WIDTH = 1920;
const HEIGHT = 1080;
const SEED = 0xb311f012;
const DEFAULT_OUT = join(OUT_DIR, 'hd-second', 'contrast-texture-1920x1080.png');

function parseOutArg(argv: readonly string[]): string {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') {
      const next = argv[i + 1];
      if (!next) throw new Error('Valeur manquante après --out');
      return resolve(next);
    }
  }
  return DEFAULT_OUT;
}

/** Deterministic 32-bit coordinate hash (SplitMix32-style) for per-pixel high-frequency grain. */
function hashPixel(x: number, y: number, channel: number): number {
  let h = (SEED ^ Math.imul(x + 1, 0x9e3779b1) ^ Math.imul(y + 1, 0x85ebca77) ^ Math.imul(channel + 1, 0xc2b2ae3d)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function clampByte(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

/** Generates a 1920×1080 high-contrast chromatic checkerboard + zone-plate rings + deterministic grain. */
function generateContrastTextureRgb(width: number, height: number): Uint8Array {
  const rgb = new Uint8Array(width * height * 3);
  const palette: readonly [number, number, number][] = [
    [245, 30, 75],   // vivid crimson
    [15, 225, 235],  // bright cyan
    [250, 210, 20],  // high-contrast amber
    [25, 35, 195],   // deep cobalt
    [40, 220, 85],   // saturated emerald
    [235, 240, 245], // near white
    [18, 16, 28],    // deep ink
    [225, 65, 220],  // vivid magenta
  ];
  const cx = width * 0.48;
  const cy = height * 0.52;

  for (let y = 0; y < height; y++) {
    const cellY = y >> 6; // 64 px macro-cells (visible as 8×8 px blocks in the 240×135 preview)
    const dy = y - cy;
    for (let x = 0; x < width; x++) {
      const cellX = x >> 6;
      const dx = x - cx;
      const dist = Math.hypot(dx, dy);

      // Macro high-contrast chromatic grid (all 8 palette entries evenly distributed)
      const pIdx = (cellX * 3 + cellY * 5 + ((cellX >> 1) ^ (cellY >> 1))) & 7;
      const base = palette[pIdx]!;

      // High-contrast concentric rings + sharp diagonal stripes
      const ring = Math.sin(dist * 0.14 + Math.sin((x - y) * 0.015) * 2.5) > 0 ? 34 : -34;
      const diag = (((x + y) >> 3) & 1) === 0 ? 22 : -22;

      // Cross-tile micro-checkerboard (2×2) for high spatial frequency
      const micro = (((x >> 1) ^ (y >> 1)) & 1) === 0 ? 14 : -14;

      // Per-pixel deterministic grain (±32)
      const gR = ((hashPixel(x, y, 0) & 0x3f) - 32);
      const gG = ((hashPixel(x, y, 1) & 0x3f) - 32);
      const gB = ((hashPixel(x, y, 2) & 0x3f) - 32);

      const off = (y * width + x) * 3;
      rgb[off] = clampByte(base[0] + ring + diag + micro + gR);
      rgb[off + 1] = clampByte(base[1] - ring + diag - micro + gG);
      rgb[off + 2] = clampByte(base[2] + ring - diag + micro + gB);
    }
  }
  return rgb;
}

function summarizeRgb(rgb: Uint8Array): { meanRgb: [number, number, number]; stdDevLuma: number } {
  const n = rgb.length / 3;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumY = 0;
  let sumY2 = 0;
  for (let i = 0; i < rgb.length; i += 3) {
    const r = rgb[i]!;
    const g = rgb[i + 1]!;
    const b = rgb[i + 2]!;
    sumR += r;
    sumG += g;
    sumB += b;
    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    sumY += y;
    sumY2 += y * y;
  }
  const meanY = sumY / n;
  const variance = Math.max(0, sumY2 / n - meanY * meanY);
  return {
    meanRgb: [+(sumR / n).toFixed(1), +(sumG / n).toFixed(1), +(sumB / n).toFixed(1)],
    stdDevLuma: +Math.sqrt(variance).toFixed(1),
  };
}

const outPath = parseOutArg(process.argv.slice(2));
const rgb = generateContrastTextureRgb(WIDTH, HEIGHT);
const png = encodePng(WIDTH, HEIGHT, rgb);
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, png);

// Sanity check: decode round-trip matches exact generated RGB bytes.
const decoded = decodePngRgb(png);
if (decoded.width !== WIDTH || decoded.height !== HEIGHT || !Buffer.from(decoded.rgb).equals(Buffer.from(rgb))) {
  throw new Error('Round-trip PNG decode mismatch');
}

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
console.log(
  JSON.stringify(
    {
      photo: outPath,
      width: WIDTH,
      height: HEIGHT,
      seed: `0x${SEED.toString(16)}`,
      pngBytes: png.length,
      rgbBytes: rgb.length,
      pngSha256: sha(png),
      rgbSha256: sha(rgb),
      stats: summarizeRgb(rgb),
    },
    null,
    2,
  ),
);
