import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { groth16, type Groth16ProofJson } from 'snarkjs';
import { offerBinding, type DealTerms } from './binding.ts';
import { encodeProof } from './bn254.ts';
import { publicInputs, publicSignals, witnessInput } from './offer.ts';
import { decodePngRgb } from './png.ts';
import { BUILD_DIR } from './paths.ts';
import type { PubKey, Zkcp } from './zkcp.ts';

export const CIRCUIT_WASM = join(BUILD_DIR, 'zkcp_photo/zkcp_photo_js/zkcp_photo.wasm');
export const CIRCUIT_ZKEY = join(BUILD_DIR, 'zkcp_photo/zkcp_photo_final.zkey');

/** Everything the seller publishes before payment. Contains no secret. */
export interface PublicOffer {
  terms: Record<string, string | number>;
  publicSignals: string[];
  proof: Groth16ProofJson;
  sorobanProof: { a: string; b: string; c: string };
  ciphertext: string[];
}

export interface OfferWithSecret {
  offer: PublicOffer;
  /** Revealed on chain by `claim`; kept by the seller until the escrow is funded. */
  keySecret: bigint;
  proveMs: number;
}

export const termsToJson = (t: DealTerms) => ({ ...t, dealId: Number(t.dealId), amount: t.amount.toString() });

/** Seller: encrypt the PNG's canonical RGB to the agency and prove the ZKCP statement. */
export async function createOffer(z: Zkcp, pngPath: string, buyerPk: PubKey, terms: DealTerms): Promise<OfferWithSecret> {
  const { rgb, width, height } = decodePngRgb(readFileSync(pngPath));
  const sealed = z.seal(rgb, buyerPk);
  const binding = offerBinding(terms);
  const t0 = performance.now();
  const { proof, publicSignals: signals } = await groth16.fullProve(witnessInput(z, rgb, width, height, sealed, buyerPk, binding), CIRCUIT_WASM, CIRCUIT_ZKEY);
  const proveMs = performance.now() - t0;
  const expected = publicSignals(publicInputs(z, rgb, width, height, sealed, buyerPk, binding));
  if (signals.join() !== expected.join()) throw new Error('prover returned unexpected public signals');
  return {
    offer: { terms: termsToJson(terms), publicSignals: signals, proof, sorobanProof: encodeProof(proof), ciphertext: sealed.ciphertext.map(String) },
    keySecret: sealed.secrets.keySecret,
    proveMs,
  };
}

/** What the seller reads back from the chain before deciding to reveal `keySecret`. */
export interface ObservedDeal {
  state: 'Funded' | 'Claimed' | 'Refunded' | 'Missing';
  seller: string;
  buyer: string;
  token: string;
  amount: bigint;
  claimDeadlineLedger: number;
  keyLock: bigint;
}

export type RevealDecision = { reveal: true } | { reveal: false; reason: string };

/**
 * The claim transaction exposes keySecret as soon as it is simulated or broadcast, even if it then fails.
 * Reveal only when the escrow is already funded with the agreed terms and enough ledgers remain for the
 * claim (or anyone replaying it) to land before the deadline; after the deadline a visible key + refund
 * would hand the photo to the agency for free.
 */
export function revealDecision(deal: ObservedDeal, terms: DealTerms, keyLock: bigint, currentLedger: number, safetyLedgers: number): RevealDecision {
  if (deal.state !== 'Funded') return { reveal: false, reason: `escrow is ${deal.state}` };
  const mismatch = (
    [
      ['seller', deal.seller === terms.seller],
      ['buyer', deal.buyer === terms.buyer],
      ['token', deal.token === terms.token],
      ['amount', deal.amount === terms.amount],
      ['deadline', deal.claimDeadlineLedger === terms.claimDeadlineLedger],
      ['keyLock', deal.keyLock === keyLock],
    ] as const
  ).find(([, ok]) => !ok);
  if (mismatch) return { reveal: false, reason: `${mismatch[0]} differs from the offer` };
  if (currentLedger + safetyLedgers > deal.claimDeadlineLedger) return { reveal: false, reason: 'too close to the claim deadline' };
  return { reveal: true };
}
