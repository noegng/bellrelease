import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { PNG } from 'pngjs';
import { expect, it } from 'vitest';

const artifact = (file: string) => readFileSync(new URL('../../prototype-c/deployments/' + file, import.meta.url));
it('matches the central NASA tile, rejects one pixel and accepts a reset', async () => {
  const { data, width } = PNG.sync.read(artifact('hd-preview-deal-1.png'));
  const { tiles } = JSON.parse(gunzipSync(artifact('hd-offer-deal-1.json.gz')).toString());
  const rgb: number[] = [];
  for (let y = 63; y < 72; y++) for (let x = 112; x < 128; x++) {
    const at = (y * width + x) * 4;
    rgb.push(...data.subarray(at, at + 3));
  }
  const { checkTile } = await import('../src/tile');
  const expected = tiles[112].publicSignals[2];
  expect(checkTile(false)).toEqual({ rgb, expected, actual: expected });
  const changed = checkTile(true);
  expect(changed.actual).not.toBe(expected);
  expect(changed.rgb.filter((v, i) => v !== rgb[i])).toHaveLength(1);
  expect(checkTile(false).actual).toBe(expected);
});

it('keeps the proof page to the HD sale and distinguishes the optional Wasm check', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  expect(html).not.toMatch(/ML-DSA|Earlier|prototype C|\(FR\)/);
  expect(html).toContain('The verifier checks the published proofs and both settlements.');
  expect(html).toContain('An optional local Wasm build is compared with the deployed code.');
  expect(html).not.toMatch(/\d+ checks plus|\d+\/\d+ PASS/);
});
