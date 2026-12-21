// Writes contract/src/vk.rs from fixtures/vkey.json (fixed verification key embedded in the escrow).
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { encodeVkey, type VkeyJson } from '../src/bn254.ts';
import { FIXTURES_DIR, PROTO_ROOT } from '../src/paths.ts';

const vkey = JSON.parse(readFileSync(join(FIXTURES_DIR, 'vkey.json'), 'utf8')) as VkeyJson;
const enc = encodeVkey(vkey);
const arr = (b: Buffer) => `[${Array.from(b, (x) => `0x${x.toString(16).padStart(2, '0')}`).join(', ')}]`;
writeFileSync(
  join(PROTO_ROOT, 'contract/src/vk.rs'),
  `// AUTO-GENERATED from fixtures/vkey.json by scripts/export-vk.ts. Do not edit.
use crate::groth16::FixedVerifyingKey;

#[allow(dead_code)]
pub const N_PUBLIC: usize = ${vkey.nPublic};
pub const VK_SHA256: [u8; 32] = ${arr(enc.sha256)};
const ALPHA: [u8; 64] = ${arr(enc.alpha)};
const BETA: [u8; 128] = ${arr(enc.beta)};
const GAMMA: [u8; 128] = ${arr(enc.gamma)};
const DELTA: [u8; 128] = ${arr(enc.delta)};
const IC: [[u8; 64]; ${enc.ic.length}] = [
${enc.ic.map((p) => `    ${arr(p)},`).join('\n')}
];

pub const FIXED_VK: FixedVerifyingKey = FixedVerifyingKey { alpha_g1: &ALPHA, beta_g2: &BETA, gamma_g2: &GAMMA, delta_g2: &DELTA, ic: &IC };
`,
);
console.log(`wrote contract/src/vk.rs (nPublic=${vkey.nPublic}, sha256=${enc.sha256.toString('hex')})`);
