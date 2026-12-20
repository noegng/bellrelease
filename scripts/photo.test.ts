import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { PHOTO_H, PHOTO_W, addSmoke, renderPhoto, retouchedPhoto } from './lib/photo.js';
import { encodePng } from './lib/png.js';
import { bytesToHex, sha256 } from './lib/pq-core.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Minimal decoder for the PNGs encodePng writes: 8-bit RGB, filter 0, no interlace. */
function decodePng(png: Uint8Array): { width: number; height: number; rgb: Uint8Array } {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  expect(Array.from(png.slice(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  let offset = 8;
  let width = 0;
  let height = 0;
  const idat: Uint8Array[] = [];
  const types: string[] = [];
  while (offset < png.length) {
    const length = view.getUint32(offset);
    const type = new TextDecoder().decode(png.slice(offset + 4, offset + 8));
    const data = png.slice(offset + 8, offset + 8 + length);
    types.push(type);
    if (type === 'IHDR') {
      width = view.getUint32(offset + 8);
      height = view.getUint32(offset + 12);
      expect(Array.from(data.slice(8))).toEqual([8, 2, 0, 0, 0]);
    }
    if (type === 'IDAT') idat.push(data);
    offset += 12 + length;
  }
  expect(types).toEqual(['IHDR', 'IDAT', 'IEND']);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 3;
  const rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    expect(raw[y * (stride + 1)]).toBe(0);
    rgb.set(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), y * stride);
  }
  return { width, height, rgb };
}

const diffPixels = (a: Uint8Array, b: Uint8Array): number => {
  let n = 0;
  for (let i = 0; i < a.length; i += 3) if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) n++;
  return n;
};

describe('png: deterministic 8-bit RGB encoder', () => {
  it('round-trips pixels through a standard zlib inflate', () => {
    const rgb = new Uint8Array(5 * 3 * 3).map((_, i) => (i * 37) & 0xff);
    const png = encodePng(5, 3, rgb);
    expect(decodePng(png)).toEqual({ width: 5, height: 3, rgb });
  });

  it('rejects a pixel buffer of the wrong size', () => {
    expect(() => encodePng(4, 4, new Uint8Array(10))).toThrow(/48 bytes/);
  });
});

describe('photo: Amara’s night shot', () => {
  it('renders the same pixels every time', () => {
    const a = renderPhoto();
    expect(a.width).toBe(PHOTO_W);
    expect(a.height).toBe(PHOTO_H);
    expect(bytesToHex(a.rgb)).toBe(bytesToHex(renderPhoto().rgb));
  });

  it('erasing the rescuer and adding smoke both change the picture', () => {
    const original = renderPhoto();
    const erased = retouchedPhoto();
    const smoke = addSmoke(original);
    expect(diffPixels(original.rgb, erased.rgb)).toBeGreaterThan(40);
    expect(diffPixels(original.rgb, smoke.rgb)).toBeGreaterThan(40);
    expect(bytesToHex(original.rgb)).toBe(bytesToHex(renderPhoto().rgb)); // addSmoke does not mutate
  });

  it('matches fixtures/amara-original.png and amara-retouched.png byte for byte', async () => {
    const original = new Uint8Array(await readFile(resolve(REPO_ROOT, 'fixtures/amara-original.png')));
    const retouched = new Uint8Array(await readFile(resolve(REPO_ROOT, 'fixtures/amara-retouched.png')));
    const photo = renderPhoto();
    expect(bytesToHex(original)).toBe(bytesToHex(encodePng(photo.width, photo.height, photo.rgb)));
    const erased = retouchedPhoto();
    expect(bytesToHex(retouched)).toBe(bytesToHex(encodePng(erased.width, erased.height, erased.rgb)));
    expect(original.length).toBe(retouched.length);
    expect(bytesToHex(await sha256(original))).not.toBe(bytesToHex(await sha256(retouched)));
  });
});
