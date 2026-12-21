import { buildPoseidon, type PoseidonFn } from 'circomlibjs';
import { packBytes } from './field.ts';

const RATE = 15;
export const ORIG_DOMAIN = 1001n;
export const PREVIEW_DOMAIN = 1002n;
export const CIPHERTEXT_DOMAIN = 1003n;

export interface Hasher {
  poseidon(inputs: readonly bigint[]): bigint;
  /** Chained Poseidon(16): state = Poseidon(acc, 15 elements), acc starts at the domain tag (repo convention). */
  chain(elements: readonly bigint[], domain: bigint): bigint;
  origCommitment(rgb: Uint8Array): bigint;
  previewCommitment(preview: Uint8Array): bigint;
  ciphertextCommitment(ciphertext: readonly bigint[]): bigint;
}

export async function createHasher(): Promise<Hasher> {
  const p: PoseidonFn = await buildPoseidon();
  const poseidon = (inputs: readonly bigint[]) => p.F.toObject(p(inputs));
  const chain = (elements: readonly bigint[], domain: bigint) => {
    let acc = domain;
    for (let s = 0; s * RATE < elements.length; s++) {
      const block = Array.from({ length: RATE }, (_, r) => elements[s * RATE + r] ?? 0n);
      acc = poseidon([acc, ...block]);
    }
    return acc;
  };
  return {
    poseidon,
    chain,
    origCommitment: (rgb) => chain(packBytes(rgb), ORIG_DOMAIN),
    previewCommitment: (preview) => chain(packBytes(preview), PREVIEW_DOMAIN),
    ciphertextCommitment: (ct) => chain(ct, CIPHERTEXT_DOMAIN),
  };
}
