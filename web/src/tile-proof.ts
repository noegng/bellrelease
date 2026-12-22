// Sale A, tile index 112: the buyer's check for one tile, run for real in the browser. Loaded on demand.
// It covers the encrypted tile, its preview and the sale; `pnpm verify` does the same for all 225 tiles.
import { bn254 } from '@noble/curves/bn254.js';
import { poseidon16 } from 'poseidon-lite/poseidon16';
import vkey from '../../prototype-c/fixtures/hd-vkey.json';
import { report } from './hd-replay';
import { checkTile } from './tile';
import published from './tile-proof.json';

export type TileProof = typeof published;

const TILE_INDEX = '112';
const CIPHERTEXT_DOMAIN = 1003n;
const { Fp2, Fp12 } = bn254.fields;

const g1 = ([x, y]: readonly string[]) => {
  const p = bn254.G1.Point.fromAffine({ x: BigInt(x!), y: BigInt(y!) });
  p.assertValidity();
  return p;
};
const g2 = ([x, y]: readonly (readonly string[])[]) => {
  const fp2 = (c: readonly string[]) => Fp2.fromBigTuple([BigInt(c[0]!), BigInt(c[1]!)]);
  const p = bn254.G2.Point.fromAffine({ x: fp2(x!), y: fp2(y!) });
  p.assertValidity();
  return p;
};

/** Groth16: e(A, B) = e(α, β) · e(Σ sᵢ·ICᵢ, γ) · e(C, δ). */
function groth16Verifies(signals: readonly string[], proof: TileProof['proof']): boolean {
  const inputs = vkey.IC.slice(1).reduce((sum, ic, i) => sum.add(g1(ic).multiplyUnsafe(BigInt(signals[i]!))), g1(vkey.IC[0]!));
  const product = bn254.pairingBatch([
    { g1: g1(proof.pi_a).negate(), g2: g2(proof.pi_b) },
    { g1: g1(vkey.vk_alpha_1), g2: g2(vkey.vk_beta_2) },
    { g1: inputs, g2: g2(vkey.vk_gamma_2) },
    { g1: g1(proof.pi_c), g2: g2(vkey.vk_delta_2) },
  ]);
  return Fp12.eql(product, Fp12.ONE);
}

function ciphertextCommitment(ciphertext: readonly string[]): string {
  let acc = CIPHERTEXT_DOMAIN;
  for (let at = 0; at < ciphertext.length; at += 15) {
    acc = poseidon16([acc, ...Array.from({ length: 15 }, (_, i) => BigInt(ciphertext[at + i] ?? 0))]);
  }
  return acc.toString();
}

/** BN254 scalar field order, and the length of one 128 × 72 tile's ciphertext, as the buyer's full check requires. */
const FR = 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001n;
const TILE_CIPHERTEXT_LENGTH = 895;
const canonical = (v: string): boolean => /^(0|[1-9]\d{0,76})$/.test(v) && BigInt(v) < FR;

/** True when this encrypted tile provably contains the pixels averaged in the preview shown, for sale A. */
export function verifyTileProof({ publicSignals: s, proof, ciphertext }: TileProof = published): boolean {
  if (s.length !== vkey.nPublic || ciphertext.length !== TILE_CIPHERTEXT_LENGTH) return false;
  if (![...s, ...ciphertext].every(canonical)) return false;
  const sale = report.deals.A;
  const [index, , preview, encrypted, keyLock, buyerX, buyerY, , , binding] = s;
  return (
    index === TILE_INDEX &&
    preview === checkTile(false).actual &&
    encrypted === ciphertextCommitment(ciphertext) &&
    keyLock === sale.keyLock &&
    buyerX === sale.agencyBabyJubjubPk[0] &&
    buyerY === sale.agencyBabyJubjubPk[1] &&
    binding === sale.saleBinding &&
    groth16Verifies(s, proof)
  );
}
