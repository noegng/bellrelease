// Soroban / EIP-197 encodings of snarkjs Groth16 objects (ported from zk-comparison/a-full/scripts/lib/bn254-encoding.mjs).
import { createHash } from 'node:crypto';
import type { Groth16ProofJson } from 'snarkjs';
import { FR } from './field.ts';

export const FP = 0x30644e72e131a029b85045b68181585d97816a916871ca8d3c208c16d87cfd47n;

function be32(value: string | bigint, modulus: bigint): Buffer {
  const n = BigInt(value);
  if (n < 0n || n >= modulus) throw new RangeError(`value out of canonical range: ${n}`);
  return Buffer.from(n.toString(16).padStart(64, '0'), 'hex');
}

export const encodeFr = (v: string | bigint) => be32(v, FR);

/** G1 affine [x, y, 1] -> be(x) || be(y). */
export function encodeG1(pt: readonly string[]): Buffer {
  if (BigInt(pt[2] ?? '1') !== 1n) throw new Error('expected affine G1 point');
  return Buffer.concat([be32(pt[0]!, FP), be32(pt[1]!, FP)]);
}

/** G2 affine [[x0, x1], [y0, y1], [1, 0]] -> be(x1) || be(x0) || be(y1) || be(y0). */
export function encodeG2(pt: readonly (readonly string[])[]): Buffer {
  const [x, y] = pt;
  return Buffer.concat([be32(x![1]!, FP), be32(x![0]!, FP), be32(y![1]!, FP), be32(y![0]!, FP)]);
}

export interface VkeyJson {
  protocol: string;
  curve: string;
  nPublic: number;
  vk_alpha_1: string[];
  vk_beta_2: string[][];
  vk_gamma_2: string[][];
  vk_delta_2: string[][];
  IC: string[][];
}

export function encodeVkey(vkey: VkeyJson) {
  if (vkey.protocol !== 'groth16' || vkey.curve !== 'bn128' || vkey.IC.length !== vkey.nPublic + 1) {
    throw new Error('unexpected verification key');
  }
  const alpha = encodeG1(vkey.vk_alpha_1);
  const beta = encodeG2(vkey.vk_beta_2);
  const gamma = encodeG2(vkey.vk_gamma_2);
  const delta = encodeG2(vkey.vk_delta_2);
  const ic = vkey.IC.map(encodeG1);
  const sha256 = createHash('sha256').update(Buffer.concat([alpha, beta, gamma, delta, ...ic])).digest();
  return { alpha, beta, gamma, delta, ic, sha256 };
}

export function encodeProof(proof: Groth16ProofJson) {
  return { a: encodeG1(proof.pi_a).toString('hex'), b: encodeG2(proof.pi_b).toString('hex'), c: encodeG1(proof.pi_c).toString('hex') };
}
