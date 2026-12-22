import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decodePngRgb } from '../src/png.ts';
import { resize2x2 } from '../src/resize.ts';
import { createHasher } from '../src/commit.ts';
import { ORIGINAL_PNG, RETOUCHED_PNG, EXISTING_PUBLIC_JSON } from '../src/paths.ts';

const existing = JSON.parse(readFileSync(EXISTING_PUBLIC_JSON, 'utf8')) as [string, string];

test('original PNG decoded to canonical 128×72 RGB', () => {
  const img = decodePngRgb(readFileSync(ORIGINAL_PNG));
  assert.equal(img.width, 128);
  assert.equal(img.height, 72);
  assert.equal(img.rgb.length, 128 * 72 * 3);
});

test('commitments identical to the existing 2×2 Poseidon proof (zk/public.json)', async () => {
  const h = await createHasher();
  const { rgb } = decodePngRgb(readFileSync(ORIGINAL_PNG));
  assert.equal(h.origCommitment(rgb).toString(), existing[0]);
  assert.equal(h.previewCommitment(resize2x2(rgb, 128, 72)).toString(), existing[1]);
});

test('the retouched photo gives a different original commitment', async () => {
  const h = await createHasher();
  const { rgb } = decodePngRgb(readFileSync(RETOUCHED_PNG));
  assert.notEqual(h.origCommitment(rgb).toString(), existing[0]);
});
