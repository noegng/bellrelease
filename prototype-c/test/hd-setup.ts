// Test-only Groth16 setup for the small tile circuit: a throwaway powers of tau made in process
// (power 14), cached in build/ under a hash of the circuit sources. Never used for the 1920×1080 run.
// Test files run in parallel processes: a lock file makes the first one build it and the others wait.
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { curves, powersOfTau, zKey } from 'snarkjs';
import { compileTileCircuit } from '../src/hd/circuit.ts';
import type { HdGeometry } from '../src/hd/tiles.ts';
import { BUILD_DIR, REPO_ROOT } from '../src/paths.ts';

export const SMALL: HdGeometry = { width: 16, height: 8, tileW: 8, tileH: 4, logBlock: 2 };

async function withLock<T>(path: string, f: () => Promise<T>): Promise<T> {
  for (;;) {
    try {
      closeSync(openSync(path, 'wx'));
      break;
    } catch {
      if (existsSync(path) && Date.now() - statSync(path).mtimeMs > 10 * 60_000) unlinkSync(path); // stale
      await sleep(250);
    }
  }
  try {
    return await f();
  } finally {
    unlinkSync(path);
  }
}

export async function smallTileSetup(): Promise<{ wasm: string; zkey: string; vkey: unknown }> {
  const sources = ['prototype-c/circuits/zkcp_tile_lib.circom', 'prototype-c/circuits/zkcp_photo_lib.circom', 'zk/circuits/resize_2x2_bound_lib.circom'];
  const tag = createHash('sha256');
  for (const s of sources) tag.update(readFileSync(join(REPO_ROOT, s)));
  const name = `hd_test_${tag.digest('hex').slice(0, 12)}`;
  const dir = join(BUILD_DIR, name);
  const wasm = join(dir, `${name}_js`, `${name}.wasm`);
  const zkey = join(dir, 'final.zkey');
  const vkeyPath = join(dir, 'vkey.json');
  mkdirSync(BUILD_DIR, { recursive: true });
  await withLock(join(BUILD_DIR, `${name}.lock`), async () => {
    if (existsSync(vkeyPath)) return;
    console.log("Preparing HD test keys (first run can take several minutes)…");
    const { r1cs } = compileTileCircuit({ name, geometry: SMALL, r1cs: true });
    const curve = await curves.getCurveFromName('bn128');
    const p0 = join(dir, 'pot0.ptau');
    const p1 = join(dir, 'pot1.ptau');
    const ptau = join(dir, 'pot_final.ptau');
    await powersOfTau.newAccumulator(curve, 14, p0);
    await powersOfTau.contribute(p0, p1, 'test', randomBytes(32).toString('hex'));
    console.log("HD tests: preparing phase 2 (power 14)…");
    await powersOfTau.preparePhase2(p1, ptau);
    console.log("HD tests: generating the small tile proving key…");
    await zKey.newZKey(r1cs, ptau, join(dir, 'z0.zkey'));
    await zKey.contribute(join(dir, 'z0.zkey'), `${zkey}.tmp`, 'test', randomBytes(32).toString('hex'));
    renameSync(`${zkey}.tmp`, zkey);
    writeFileSync(vkeyPath, JSON.stringify(await zKey.exportVerificationKey(zkey)));
  });
  return { wasm, zkey, vkey: JSON.parse(readFileSync(vkeyPath, 'utf8')) };
}
