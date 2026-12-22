import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import published from '../src/tile-proof.json';
import { verifyTileProof, type TileProof } from '../src/tile-proof';

describe('the real proof of one tile, checked in the browser', () => {
  it('is tile 112 of the offer recorded for sale A', () => {
    const file = new URL('../../prototype-c/deployments/hd-offer-deal-1.json.gz', import.meta.url);
    const { publicSignals, proof, ciphertext } = JSON.parse(gunzipSync(readFileSync(file)).toString()).tiles[112];
    expect(published).toEqual({ publicSignals, proof, ciphertext });
  });

  it('verifies, and fails for another encrypted tile, proof or signal', () => {
    expect(verifyTileProof()).toBe(true);
    const changed = (edit: (p: TileProof) => void) => {
      const p = structuredClone(published);
      edit(p);
      return verifyTileProof(p);
    };
    expect(changed((p) => (p.ciphertext[0] = '1'))).toBe(false);
    expect(changed((p) => (p.proof.pi_c = p.proof.pi_a))).toBe(false);
    // Signal 1 (the original's commitment) is only constrained by the proof itself.
    expect(changed((p) => (p.publicSignals[1] = '1'))).toBe(false);
    for (const i of [0, 2, 3, 4, 5, 6, 9]) expect(changed((p) => (p.publicSignals[i] = '1')), `signal ${i}`).toBe(false);
  });
});
