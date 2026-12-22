import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { groth16, type Groth16ProofJson } from 'snarkjs';
import { offerBinding, type DealTerms, type SaleTerms } from './binding.ts';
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

/** What the seller reads back from the chain before locking or revealing `keySecret`. */
export interface ObservedDeal {
  state: 'Funded' | 'ClaimLocked' | 'Claimed' | 'Refunded' | 'Missing';
  seller: string;
  buyer: string;
  token: string;
  amount: bigint;
  claimDeadlineLedger: number;
  keyLock: bigint;
  /** Set once the seller's `lock_claim` is final: last ledger at which `claim` pays. */
  revealDeadlineLedger?: number;
}

export type RevealDecision = { reveal: true } | { reveal: false; reason: string };

function termsMismatch(deal: ObservedDeal, terms: SaleTerms, keyLock: bigint): string | undefined {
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
  return mismatch && `${mismatch[0]} differs from the offer`;
}

/**
 * The claim transaction exposes keySecret as soon as it is simulated or broadcast, even if it then fails.
 * Reveal only when the escrow holds the agreed terms and enough ledgers remain for the claim (or anyone
 * replaying it) to land before the window closes; afterwards a visible key + refund would hand the photo
 * to the agency for free. The window is the claim deadline while `Funded`, the reveal deadline once locked.
 */
export function revealDecision(deal: ObservedDeal, terms: SaleTerms, keyLock: bigint, currentLedger: number, safetyLedgers: number): RevealDecision {
  if (deal.state !== 'Funded' && deal.state !== 'ClaimLocked') return { reveal: false, reason: `escrow is ${deal.state}` };
  const mismatch = termsMismatch(deal, terms, keyLock);
  if (mismatch) return { reveal: false, reason: mismatch };
  if (deal.state === 'ClaimLocked') {
    if (deal.revealDeadlineLedger === undefined) return { reveal: false, reason: 'locked escrow without reveal deadline' };
    if (currentLedger + safetyLedgers > deal.revealDeadlineLedger) return { reveal: false, reason: 'too close to the reveal deadline' };
    return { reveal: true };
  }
  if (currentLedger + safetyLedgers > deal.claimDeadlineLedger) return { reveal: false, reason: 'too close to the claim deadline' };
  return { reveal: true };
}

/** `REVEAL_WINDOW` of both escrows: `lock_claim` replaces the claim deadline with lock ledger + 720. */
export const REVEAL_WINDOW = 720;

export type SellerStep = { step: 'lock' } | { step: 'reveal' } | { step: 'stop'; reason: string };

/**
 * Seller protocol, evaluated on state read from a final ledger: lock first (no secret, safe until the last
 * ledger of the claim window, and never so early that it brings the deadline closer), reveal only once the lock is final and the reveal window still has margin.
 */
export function sellerStep(deal: ObservedDeal, terms: SaleTerms, keyLock: bigint, currentLedger: number, safetyLedgers: number): SellerStep {
  if (deal.state === 'Funded') {
    const mismatch = termsMismatch(deal, terms, keyLock);
    if (mismatch) return { step: 'stop', reason: mismatch };
    if (currentLedger > deal.claimDeadlineLedger) return { step: 'stop', reason: 'claim window closed: never reveal, the agency may refund' };
    if (currentLedger + REVEAL_WINDOW < deal.claimDeadlineLedger) {
      return { step: 'stop', reason: `locking now would shorten the claim window: lock from ledger ${deal.claimDeadlineLedger - REVEAL_WINDOW}` };
    }
    return { step: 'lock' };
  }
  if (deal.state !== 'ClaimLocked') return { step: 'stop', reason: `escrow is ${deal.state}` };
  const d = revealDecision(deal, terms, keyLock, currentLedger, safetyLedgers);
  return d.reveal ? { step: 'reveal' } : { step: 'stop', reason: d.reason };
}

export type RetryDecision = { next: 'done' } | { next: 'retry' } | { next: 'lost'; reason: string };

/**
 * After a reveal attempt that failed or is not yet included: the key may already be public, so resubmitting
 * (with RPC simulation and a higher fee) costs nothing more in secrecy; it pays as long as the window is open.
 */
export function retryDecision(deal: ObservedDeal, currentLedger: number): RetryDecision {
  if (deal.state === 'Claimed') return { next: 'done' };
  if (deal.state !== 'ClaimLocked' && deal.state !== 'Funded') return { next: 'lost', reason: `escrow is ${deal.state}` };
  const end = deal.state === 'ClaimLocked' ? deal.revealDeadlineLedger ?? -1 : deal.claimDeadlineLedger;
  return currentLedger <= end ? { next: 'retry' } : { next: 'lost', reason: 'reveal window missed: key public, agency may refund' };
}

export type ClaimStep = SellerStep | { step: 'paid' } | { step: 'lost'; reason: string };

/**
 * What `pnpm sale claim` does next. `keySent` is true once a claim carrying the key has left this computer: from then
 * on, holding back protects nothing, so the seller retries until the last ledger of the window.
 */
export function claimStep(deal: ObservedDeal, terms: SaleTerms, keyLock: bigint, currentLedger: number, safetyLedgers: number, keySent: boolean): ClaimStep {
  const agreed = termsMismatch(deal, terms, keyLock) === undefined;
  if (agreed && deal.state === 'Claimed') return { step: 'paid' };
  if (!agreed || !keySent) return sellerStep(deal, terms, keyLock, currentLedger, safetyLedgers);
  const retry = retryDecision(deal, currentLedger);
  return retry.next === 'lost' ? { step: 'lost', reason: retry.reason } : { step: 'reveal' };
}
