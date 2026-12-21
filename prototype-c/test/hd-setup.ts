// Test-only Groth16 setup for the small tile circuit: a throwaway powers of tau made in process
// (power 14), cached in build/ under a hash of the circuit sources. Never used for the 1920×1080 run.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { curves, powersOfTau, zKey } from 'snarkjs';
import { compileTileCircuit } from '../src/hd/circuit.ts';
import type { HdGeometry } from '../src/hd/tiles.ts';
import { REPO_ROOT } from '../src/paths.ts';

export const SMALL: HdGeometry = { width: 16, height: 8, tileW: 8, tileH: 4, logBlock: 2 };

export async function smallTileSetup(): Promise<{ wasm: string; zkey: string; vkey: unknown }> {
  const sources = ['prototype-c/circuits/zkcp_tile_lib.circom', 'prototype-c/circuits/zkcp_photo_lib.circom', 'zk/circuits/resize_2x2_bound_lib.circom'];
  const tag = createHash('sha256');
  for (const s of sources) tag.update(readFileSync(join(REPO_ROOT, s)));
  const name = `hd_test_${tag.digest('hex').slice(0, 12)}`;
  const { wasm, r1cs, dir } = compileTileCircuit({ name, geometry: SMALL, r1cs: true });
  const zkey = join(dir, 'final.zkey');
  const vkeyPath = join(dir, 'vkey.json');
  if (!existsSync(vkeyPath)) {
    const curve = await curves.getCurveFromName('bn128');
    const p0 = join(dir, 'pot0.ptau');
    const p1 = join(dir, 'pot1.ptau');
    const ptau = join(dir, 'pot_final.ptau');
    await powersOfTau.newAccumulator(curve, 14, p0);
    await powersOfTau.contribute(p0, p1, 'test', randomBytes(32).toString('hex'));
    await powersOfTau.preparePhase2(p1, ptau);
    await zKey.newZKey(r1cs, ptau, join(dir, 'z0.zkey'));
    await zKey.contribute(join(dir, 'z0.zkey'), `${zkey}.tmp`, 'test', randomBytes(32).toString('hex'));
    renameSync(`${zkey}.tmp`, zkey);
    writeFileSync(vkeyPath, JSON.stringify(await zKey.exportVerificationKey(zkey)));
  }
  return { wasm, zkey, vkey: JSON.parse(readFileSync(vkeyPath, 'utf8')) };
}
