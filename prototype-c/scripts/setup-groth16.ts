// Groth16 setup for the 128×72 ZKCP circuit (default) or, with CIRCUIT=zkcp_tile_128x72 VKEY=hd-vkey.json,
// for the HD tile circuit.
//   PTAU=/path/powersOfTau28_hez_final_19.ptau node scripts/setup-groth16.ts
// Checks the public Hermez pot19 file against its published BLAKE2b-512, runs the circuit-specific
// phase 2 with ONE contribution made in memory. In a real sale that contribution must come from the
// agency (buyer): whoever knows every phase-2 secret can forge proofs (Campanelli et al., CCS 2017).
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { zKey } from 'snarkjs';
import { BUILD_DIR, FIXTURES_DIR } from '../src/paths.ts';

const PTAU_BLAKE2B_512 =
  'bca9d8b04242f175189872c42ceaa21e2951e0f0f272a0cc54fc37193ff6648600eaf1c555c70cdedfaf9fb74927de7aa1d33dc1e2a7f1a50619484989da0887';

const ptau = process.env.PTAU;
if (!ptau || !existsSync(ptau)) throw new Error('set PTAU to powersOfTau28_hez_final_19.ptau (https://circom.info/powersOfTau28_hez_final_19.ptau)');
const circuit = process.env.CIRCUIT ?? 'zkcp_photo';
const dir = join(BUILD_DIR, circuit);
const r1cs = join(dir, `${circuit}.r1cs`);
if (!existsSync(r1cs)) throw new Error('compile the circuit first (`pnpm circuit:build` or `pnpm hd:build`)');

const hash = createHash('blake2b512');
for await (const chunk of createReadStream(ptau)) hash.update(chunk);
const digest = hash.digest('hex');
if (digest !== PTAU_BLAKE2B_512) throw new Error(`ptau BLAKE2b-512 mismatch: ${digest}`);
console.log('ptau BLAKE2b-512 OK');

const t0 = performance.now();
const zkey0 = join(dir, `${circuit}_0000.zkey`);
await zKey.newZKey(r1cs, ptau, zkey0);
const t1 = performance.now();

const entropy = randomBytes(64);
const zkeyFinal = join(dir, `${circuit}_final.zkey`);
const contribution = await zKey.contribute(zkey0, zkeyFinal, 'agency-phase2-demo', entropy.toString('hex'));
entropy.fill(0);
rmSync(zkey0);
const t2 = performance.now();

const vkey = await zKey.exportVerificationKey(zkeyFinal);
writeFileSync(join(FIXTURES_DIR, process.env.VKEY ?? 'vkey.json'), JSON.stringify(vkey, null, 1) + '\n');
console.log(
  JSON.stringify({
    setupSeconds: +((t1 - t0) / 1000).toFixed(1),
    contributionSeconds: +((t2 - t1) / 1000).toFixed(1),
    contributionHash: Buffer.from(contribution).toString('hex'),
  }),
);
process.exit(0);
