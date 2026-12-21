import { resize2x2 } from './resize.ts';
import type { PubKey, Sealed, Zkcp } from './zkcp.ts';

export interface PublicInputs {
  origCommitment: bigint;
  previewCommitment: bigint;
  ctCommitment: bigint;
  keyLock: bigint;
  buyerPk: PubKey;
  ephPk: PubKey;
  offerBinding: bigint;
}

/** Public signals in circuit order (snarkjs flattens arrays). */
export function publicSignals(p: PublicInputs): string[] {
  return [p.origCommitment, p.previewCommitment, p.ctCommitment, p.keyLock, ...p.buyerPk, ...p.ephPk, p.offerBinding].map(String);
}

export function publicInputs(z: Zkcp, rgb: Uint8Array, width: number, height: number, sealed: Sealed, buyerPk: PubKey, offerBinding: bigint): PublicInputs {
  return {
    origCommitment: z.hasher.origCommitment(rgb),
    previewCommitment: z.hasher.previewCommitment(resize2x2(rgb, width, height)),
    ctCommitment: z.hasher.ciphertextCommitment(sealed.ciphertext),
    keyLock: sealed.keyLock,
    buyerPk,
    ephPk: sealed.ephPk,
    offerBinding,
  };
}

/** Full witness input (private + public) for the seller's prover. Never leaves the seller's machine. */
export function witnessInput(z: Zkcp, rgb: Uint8Array, width: number, height: number, sealed: Sealed, buyerPk: PubKey, offerBinding: bigint): Record<string, unknown> {
  const p = publicInputs(z, rgb, width, height, sealed, buyerPk, offerBinding);
  return {
    rgb: Array.from(rgb, String),
    ciphertext: sealed.ciphertext.map(String),
    keySecret: sealed.secrets.keySecret.toString(),
    ephSk: sealed.secrets.ephSk.toString(),
    origCommitment: p.origCommitment.toString(),
    previewCommitment: p.previewCommitment.toString(),
    ctCommitment: p.ctCommitment.toString(),
    keyLock: p.keyLock.toString(),
    buyerPk: p.buyerPk.map(String),
    ephPk: p.ephPk.map(String),
    offerBinding: p.offerBinding.toString(),
  };
}
