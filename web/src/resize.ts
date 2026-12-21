import { xdr } from '@stellar/stellar-sdk/base';
import bundle from '../../zk/soroban_proof_bundle.json';
import deployment from '../../zk/testnet_deployment.json';
import { hexToBytes } from '../../scripts/lib/pq-core';

export const verifier = deployment.contract.contractId;
const negatives = bundle.negativeCases;
export const cases = [
  { label: 'Original', input: bundle.valid, expected: true },
  { label: 'Rescuer erased', input: negatives.retouchedOrigCommitment, expected: false },
  { label: 'Enlarged preview', input: negatives.upscaledThumbnail, expected: false },
  { label: 'Altered proof', input: negatives.tamperedProofNegA, expected: false },
] as const;

export function resizeArgs(input: (typeof cases)[number]['input']) {
  const bytes = (hex: string) => xdr.ScVal.scvBytes(hexToBytes(hex));
  const proof = xdr.ScVal.scvMap((['a','b','c'] as const).map(key =>
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val: bytes(input.proof[`${key}Hex`]) })
  ));
  return [proof, bytes(input.origCommitmentHex), bytes(input.previewCommitmentHex)] as const;
}
