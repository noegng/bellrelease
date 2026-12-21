import { groth16 } from 'snarkjs';
import { offerBinding, type DealTerms } from './binding.ts';
import type { PublicOffer } from './seller.ts';
import type { PubKey, Zkcp } from './zkcp.ts';

export type OfferCheck = { ok: true; keyLock: bigint; ephPk: PubKey } | { ok: false; reason: string };

/**
 * Agency, before funding: the proof holds for the published ciphertext, for its own key, for the
 * preview it was shown and for the exact deal terms it is about to sign.
 */
export async function verifyOffer(
  z: Zkcp,
  vkey: unknown,
  offer: PublicOffer,
  expect: { buyerPk: PubKey; previewCommitment: bigint; origCommitment?: bigint; terms: DealTerms },
): Promise<OfferCheck> {
  const s = offer.publicSignals.map(BigInt);
  if (s.length !== 9) return { ok: false, reason: 'wrong number of public signals' };
  const [orig, preview, ct, keyLock, bx, by, ex, ey, binding] = s as [bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint];
  if (z.hasher.ciphertextCommitment(offer.ciphertext.map(BigInt)) !== ct) return { ok: false, reason: 'ciphertext does not match its commitment' };
  if (bx !== expect.buyerPk[0] || by !== expect.buyerPk[1]) return { ok: false, reason: 'sealed for another recipient' };
  const buyerErr = z.validatePubKey([bx, by]);
  if (buyerErr) return { ok: false, reason: `invalid buyer public key: ${buyerErr}` };
  const ephErr = z.validatePubKey([ex, ey]);
  if (ephErr) return { ok: false, reason: `invalid ephemeral public key: ${ephErr}` };
  if (preview !== expect.previewCommitment) return { ok: false, reason: 'preview differs from the one shown' };
  if (expect.origCommitment !== undefined && orig !== expect.origCommitment) return { ok: false, reason: 'original differs' };
  if (binding !== offerBinding(expect.terms)) return { ok: false, reason: 'deal terms differ' };
  if (!(await groth16.verify(vkey, offer.publicSignals, offer.proof))) return { ok: false, reason: 'invalid Groth16 proof' };
  return { ok: true, keyLock, ephPk: [ex, ey] };
}
