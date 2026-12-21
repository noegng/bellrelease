import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { blockMean, checkGeometry, cropTile, HD_1080P, placeTile, previewOfTile, tileCount } from '../src/hd/tiles.ts';

const small = { width: 16, height: 8, tileW: 8, tileH: 4, logBlock: 2 };

test('1920×1080 : 225 tuiles 128×72, aperçu 240×135 par blocs 8×8', () => {
  checkGeometry(HD_1080P);
  assert.equal(tileCount(HD_1080P), 225);
  assert.equal(blockMean(new Uint8Array(1920 * 1080 * 3), 1920, 1080, 3).length, 240 * 135 * 3);
});

test('géométrie refusée si les tuiles ou les blocs ne divisent pas l’image', () => {
  assert.throws(() => checkGeometry({ ...HD_1080P, tileW: 100 }), /tile/);
  assert.throws(() => checkGeometry({ ...small, logBlock: 3 }), /block/);
});

test('découpe puis recomposition : octets identiques, chaque tuile à sa place', () => {
  const rgb = new Uint8Array(randomBytes(16 * 8 * 3));
  const out = new Uint8Array(rgb.length);
  for (let i = 0; i < tileCount(small); i++) placeTile(out, small, i, cropTile(rgb, small, i));
  assert.deepEqual(out, rgb);
  // Tile 1 is the top-right 8×4 block: its first pixel is pixel (8, 0).
  assert.deepEqual(cropTile(rgb, small, 1).subarray(0, 3), rgb.subarray(8 * 3, 8 * 3 + 3));
});

test('aperçu de l’image = assemblage des aperçus de tuiles (blocs alignés sur les tuiles)', () => {
  const rgb = new Uint8Array(randomBytes(16 * 8 * 3));
  const preview = blockMean(rgb, 16, 8, 2);
  for (let i = 0; i < tileCount(small); i++) {
    assert.deepEqual(previewOfTile(preview, small, i), blockMean(cropTile(rgb, small, i), 8, 4, 2));
  }
});

test('moyenne de bloc exacte (plancher), comme le circuit', () => {
  const rgb = new Uint8Array(4 * 4 * 3).fill(0);
  rgb[0] = 255; // one red byte in a 4×4 block: floor(255 / 16) = 15
  assert.deepEqual([...blockMean(rgb, 4, 4, 2)], [15, 0, 0]);
});
