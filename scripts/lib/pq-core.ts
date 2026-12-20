import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';

export const ML_DSA_65_PUBLIC_KEY_BYTES = 1952;
export const ML_DSA_65_SECRET_KEY_BYTES = 4032;
export const ML_DSA_65_SIGNATURE_BYTES = 3309;
export const CANONICAL_MESSAGE_BYTES = 128;

const textEncoder = new TextEncoder();

/** NIST FIPS 204 context string for studio delivery note (22 bytes, ASCII, no null terminator). */
export const CTX_DELIVER: Uint8Array = textEncoder.encode('bellrelease:deliver:v1');

/** NIST FIPS 204 context string for client acceptance receipt (21 bytes, ASCII, no null terminator). */
export const CTX_ACCEPT: Uint8Array = textEncoder.encode('bellrelease:accept:v1');

/** NIST FIPS 204 context string for client dispute notice (21 bytes, ASCII, no null terminator). */
export const CTX_REJECT: Uint8Array = textEncoder.encode('bellrelease:reject:v1');

export const DEAL_STATUS = {
  Funded: 1,
  Delivered: 2,
  Released: 3,
  Refunded: 4,
  Disputed: 5,
} as const;

export type DealStatusCode = (typeof DEAL_STATUS)[keyof typeof DEAL_STATUS];

export const CONTRACT_ERROR_NAMES: Record<number, string> = {
  1: 'InvalidAmount',
  2: 'InvalidDeadline',
  3: 'InvalidParties',
  4: 'DealAlreadyExists',
  5: 'DealNotFound',
  6: 'InvalidState',
  7: 'DeadlinePassed',
  8: 'DeadlineNotReached',
  9: 'HashMismatch',
};

export interface MlDsa65Keypair {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

export interface TestnetDeployment {
  network: 'testnet';
  horizonUrl: string;
  rpcUrl: string;
  networkPassphrase: string;
  assetCode: string;
  tokenContractId: string;
  bellreleaseContractId: string;
  buyerPublicKey: string;
  sellerPublicKey: string;
  dealIdHex: string;
  amountStroops: string;
  deliveryDeadline: number;
  reviewWindowLedgers: number;
  deployedAt: string;
}

export interface TestnetProof {
  failedTransactions: Record<'retouched', string>;
  dealIdHex: string;
  originalFileName: string;
  originalFileHashHex: string;
  tamperedFileName: string;
  tamperedFileHashHex: string;
  createDealTxHash: string;
  rejectTamperedDeliverError: string;
  deliverTxHash: string;
  releaseTxHash: string;
  releaseLedger: number;
  rejectReplayReleaseError: string;
  disputedDealIdHex: string;
  contestTxHash: string;
  rejectDisputedClaimError: string;
  /** A deal left Funded, so anyone can simulate a real `deliver` against it. */
  pendingDealIdHex: string;
  /** The seller's public ML-DSA-65 delivery signature of the original file for the pending deal. */
  pendingDeliverSigHex: string;
  rejectPendingTamperedDeliverError: string;
  /** The same escrow on another kind of file: the deployed contract's own Wasm. */
  wasmDealIdHex: string;
  wasmFileName: string;
  wasmFileHashHex: string;
  wasmTamperedFileName: string;
  wasmTamperedFileHashHex: string;
  wasmDeliverTxHash: string;
  /** Public half of the portable receipt: verifiable offline with any FIPS 204 library. */
  canonicalMessageHex: string;
  sellerPqPublicKeyHex: string;
  deliveredSigHex: string;
  buyerPqPublicKeyHex: string;
  acceptSigHex: string;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith('0x') || hex.startsWith('0X') ? hex.slice(2) : hex;
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error(`Invalid hex string (length ${clean.length})`);
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export async function sha256(data: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
  return new Uint8Array(digest);
}

export async function sha256Utf8(text: string): Promise<Uint8Array> {
  return sha256(textEncoder.encode(text));
}

export function countByteDiffs(a: Uint8Array, b: Uint8Array): number {
  const maxLen = Math.max(a.length, b.length);
  const minLen = Math.min(a.length, b.length);
  let diffs = maxLen - minLen;
  for (let i = 0; i < minLen; i++) {
    if (a[i] !== b[i]) {
      diffs++;
    }
  }
  return diffs;
}

function assertLength(name: string, bytes: Uint8Array, expected: number): void {
  if (bytes.length !== expected) {
    throw new Error(`${name} must be exactly ${expected} bytes, got ${bytes.length}`);
  }
}

/**
 * Builds the 128-byte canonical signed message specified in CONTRACTS.md v1.1:
 *   network_id (32) || contract_id (32) || deal_id (32) || file_hash (32)
 */
export function buildCanonicalMessage(
  networkId32: Uint8Array,
  contractId32: Uint8Array,
  dealId32: Uint8Array,
  fileHash32: Uint8Array,
): Uint8Array {
  assertLength('networkId32', networkId32, 32);
  assertLength('contractId32', contractId32, 32);
  assertLength('dealId32', dealId32, 32);
  assertLength('fileHash32', fileHash32, 32);

  const msg = new Uint8Array(CANONICAL_MESSAGE_BYTES);
  msg.set(networkId32, 0);
  msg.set(contractId32, 32);
  msg.set(dealId32, 64);
  msg.set(fileHash32, 96);
  return msg;
}

export function generateMlDsa65Keypair(seed?: Uint8Array): MlDsa65Keypair {
  const { publicKey, secretKey } = ml_dsa65.keygen(seed);
  assertLength('publicKey', publicKey, ML_DSA_65_PUBLIC_KEY_BYTES);
  assertLength('secretKey', secretKey, ML_DSA_65_SECRET_KEY_BYTES);
  return { publicKey, secretKey };
}

/**
 * Signs `msg` with ML-DSA-65 (FIPS 204) using the provided `context` byte string.
 * Uses `@noble/post-quantum` v0.5.x API: `ml_dsa65.sign(msg, secretKey, { context })`.
 */
export function signMlDsa65(
  msg: Uint8Array,
  secretKey: Uint8Array,
  context: Uint8Array,
): Uint8Array {
  assertLength('secretKey', secretKey, ML_DSA_65_SECRET_KEY_BYTES);
  const sig = ml_dsa65.sign(msg, secretKey, { context });
  assertLength('signature', sig, ML_DSA_65_SIGNATURE_BYTES);
  return sig;
}

/**
 * Verifies an ML-DSA-65 (FIPS 204) signature over `msg` with the provided `context`.
 * Uses `@noble/post-quantum` v0.5.x API: `ml_dsa65.verify(sig, msg, publicKey, { context })`.
 */
export function verifyMlDsa65(
  sig: Uint8Array,
  msg: Uint8Array,
  publicKey: Uint8Array,
  context: Uint8Array,
): boolean {
  if (sig.length !== ML_DSA_65_SIGNATURE_BYTES || publicKey.length !== ML_DSA_65_PUBLIC_KEY_BYTES) {
    return false;
  }
  try {
    return ml_dsa65.verify(sig, msg, publicKey, { context });
  } catch {
    return false;
  }
}

/**
 * Extracts the numeric Soroban contract error code from an RPC simulation or host error string,
 * e.g. `HostError: Error(Contract, #6)` -> `6`.
 */
export function extractContractErrorCode(errorText: string): number | null {
  const match = /Error\(\s*Contract\s*,\s*#(\d+)\s*\)/i.exec(errorText);
  if (!match?.[1]) {
    return null;
  }
  const code = Number.parseInt(match[1], 10);
  return Number.isNaN(code) ? null : code;
}

const STELLAR_SECRET_SEED_REGEX = /\bS[A-Z2-7]{55}\b/g;
const ML_DSA_SECRET_HEX_REGEX = /\b[0-9a-fA-F]{8064}\b/g;
const FORBIDDEN_KEY_NAME_REGEX = /(secret|private|seed|mnemonic|pqsk|_sk$)/i;

function scanValueForSecrets(value: unknown, path: string, leaks: string[]): void {
  if (typeof value === 'string') {
    STELLAR_SECRET_SEED_REGEX.lastIndex = 0;
    if (STELLAR_SECRET_SEED_REGEX.test(value)) {
      leaks.push(`Stellar secret seed (S...) detected at ${path}`);
    }
    ML_DSA_SECRET_HEX_REGEX.lastIndex = 0;
    if (ML_DSA_SECRET_HEX_REGEX.test(value)) {
      leaks.push(`ML-DSA-65 secret key hex (4032 bytes) detected at ${path}`);
    }
    return;
  }

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      scanValueForSecrets(value[i], `${path}[${i}]`, leaks);
    }
    return;
  }

  if (value !== null && typeof value === 'object') {
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      const childPath = path ? `${path}.${key}` : key;
      if (FORBIDDEN_KEY_NAME_REGEX.test(key)) {
        leaks.push(`Forbidden secret field name "${key}" detected at ${childPath}`);
      }
      scanValueForSecrets(val, childPath, leaks);
    }
  }
}

/**
 * Scans an arbitrary value (string, JSON object, array) for Stellar `S...` secret seeds,
 * ML-DSA-65 private keys, or forbidden secret key property names.
 */
export function findSecretLeaks(value: unknown): string[] {
  const leaks: string[] = [];
  scanValueForSecrets(value, '$', leaks);
  return leaks;
}

/**
 * Throws if `findSecretLeaks(value)` detects any secret material.
 */
export function assertNoSecretLeaks(value: unknown, label = 'payload'): void {
  const leaks = findSecretLeaks(value);
  if (leaks.length > 0) {
    throw new Error(`Secret leak check failed for ${label}: ${leaks.join('; ')}`);
  }
}

/**
 * Portable PQ receipt: every public input needed to re-check both ML-DSA-65 signatures
 * offline with any FIPS 204 library. Hex strings, no secret material.
 */
export interface PortableReceipt {
  format: 'bellrelease-pq-receipt/v2';
  algorithm: 'ML-DSA-65 (FIPS 204)';
  network_passphrase: string;
  network_id: string;
  contract_id: string;
  contract_id_hex: string;
  deal_id: string;
  /** SHA-256 of the delivered file (a photo, a Wasm, anything). */
  file_hash: string;
  canonical_message: string;
  context: { deliver: string; accept: string };
  seller_pq_pk: string;
  delivered_sig: string;
  buyer_pq_pk: string;
  accept_sig: string;
  release_tx: string;
}

const textDecoder = new TextDecoder();

export interface ReceiptParts {
  networkPassphrase: string;
  contractId: string;
  canonicalMessage: Uint8Array;
  sellerPqPublicKey: Uint8Array;
  deliveredSig: Uint8Array;
  buyerPqPublicKey: Uint8Array;
  acceptSig: Uint8Array;
  releaseTxHash: string;
}

/** Splits the canonical message back into network_id || contract_id || deal_id || file_hash. */
export function buildPortableReceipt(parts: ReceiptParts): PortableReceipt {
  const msg = parts.canonicalMessage;
  assertLength('canonicalMessage', msg, CANONICAL_MESSAGE_BYTES);
  return {
    format: 'bellrelease-pq-receipt/v2',
    algorithm: 'ML-DSA-65 (FIPS 204)',
    network_passphrase: parts.networkPassphrase,
    network_id: bytesToHex(msg.slice(0, 32)),
    contract_id: parts.contractId,
    contract_id_hex: bytesToHex(msg.slice(32, 64)),
    deal_id: bytesToHex(msg.slice(64, 96)),
    file_hash: bytesToHex(msg.slice(96, 128)),
    canonical_message: bytesToHex(msg),
    context: { deliver: textDecoder.decode(CTX_DELIVER), accept: textDecoder.decode(CTX_ACCEPT) },
    seller_pq_pk: bytesToHex(parts.sellerPqPublicKey),
    delivered_sig: bytesToHex(parts.deliveredSig),
    buyer_pq_pk: bytesToHex(parts.buyerPqPublicKey),
    accept_sig: bytesToHex(parts.acceptSig),
    release_tx: parts.releaseTxHash,
  };
}

export function receiptFromProof(deployment: TestnetDeployment, proof: TestnetProof): PortableReceipt {
  return buildPortableReceipt({
    networkPassphrase: deployment.networkPassphrase,
    contractId: deployment.bellreleaseContractId,
    canonicalMessage: hexToBytes(proof.canonicalMessageHex),
    sellerPqPublicKey: hexToBytes(proof.sellerPqPublicKeyHex),
    deliveredSig: hexToBytes(proof.deliveredSigHex),
    buyerPqPublicKey: hexToBytes(proof.buyerPqPublicKeyHex),
    acceptSig: hexToBytes(proof.acceptSigHex),
    releaseTxHash: proof.releaseTxHash,
  });
}

/**
 * Re-derives the 128-byte message from its parts (network_id = SHA-256 of the passphrase)
 * and checks both signatures. The caller still matches contract_id_hex to contract_id.
 */
export async function verifyPortableReceipt(receipt: PortableReceipt): Promise<boolean> {
  const msg = buildCanonicalMessage(
    hexToBytes(receipt.network_id),
    hexToBytes(receipt.contract_id_hex),
    hexToBytes(receipt.deal_id),
    hexToBytes(receipt.file_hash),
  );
  return (
    bytesToHex(await sha256Utf8(receipt.network_passphrase)) === receipt.network_id &&
    bytesToHex(msg) === receipt.canonical_message &&
    receipt.context.deliver === textDecoder.decode(CTX_DELIVER) &&
    receipt.context.accept === textDecoder.decode(CTX_ACCEPT) &&
    verifyMlDsa65(hexToBytes(receipt.delivered_sig), msg, hexToBytes(receipt.seller_pq_pk), CTX_DELIVER) &&
    verifyMlDsa65(hexToBytes(receipt.accept_sig), msg, hexToBytes(receipt.buyer_pq_pk), CTX_ACCEPT)
  );
}
