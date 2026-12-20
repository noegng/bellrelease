import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import {
  CANONICAL_MESSAGE_BYTES,
  CTX_ACCEPT,
  CTX_DELIVER,
  CTX_REJECT,
  ML_DSA_65_PUBLIC_KEY_BYTES,
  ML_DSA_65_SECRET_KEY_BYTES,
  ML_DSA_65_SIGNATURE_BYTES,
  assertNoSecretLeaks,
  buildCanonicalMessage,
  bytesToHex,
  countByteDiffs,
  extractContractErrorCode,
  findSecretLeaks,
  generateMlDsa65Keypair,
  hexToBytes,
  buildPortableReceipt,
  sha256,
  sha256Utf8,
  signMlDsa65,
  verifyMlDsa65,
  verifyPortableReceipt,
} from './lib/pq-core.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');

function filledBytes(length: number, value: number): Uint8Array {
  return new Uint8Array(length).fill(value);
}

describe('pq-core: ML-DSA-65 (FIPS 204) & BellRelease primitives', () => {
  it('defines exact FIPS 204 context tags', () => {
    expect(CTX_DELIVER.length).toBe(22);
    expect(CTX_ACCEPT.length).toBe(21);
    expect(CTX_REJECT.length).toBe(21);
    expect(new TextDecoder().decode(CTX_DELIVER)).toBe('bellrelease:deliver:v1');
    expect(new TextDecoder().decode(CTX_ACCEPT)).toBe('bellrelease:accept:v1');
    expect(new TextDecoder().decode(CTX_REJECT)).toBe('bellrelease:reject:v1');
  });

  it('builds a 128-byte canonical message in exact concatenation order', () => {
    const networkId = filledBytes(32, 0x11);
    const contractId = filledBytes(32, 0x22);
    const dealId = filledBytes(32, 0x33);
    const fileHash = filledBytes(32, 0x44);

    const msg = buildCanonicalMessage(networkId, contractId, dealId, fileHash);
    expect(msg.length).toBe(CANONICAL_MESSAGE_BYTES);
    expect(msg.slice(0, 32)).toEqual(networkId);
    expect(msg.slice(32, 64)).toEqual(contractId);
    expect(msg.slice(64, 96)).toEqual(dealId);
    expect(msg.slice(96, 128)).toEqual(fileHash);

    expect(() =>
      buildCanonicalMessage(filledBytes(31, 0), contractId, dealId, fileHash),
    ).toThrow(/32 bytes/);
  });

  it('generates ML-DSA-65 keys of 1952B / 4032B and signs with 3309B signature', () => {
    const kp = generateMlDsa65Keypair();
    expect(kp.publicKey.length).toBe(ML_DSA_65_PUBLIC_KEY_BYTES);
    expect(kp.secretKey.length).toBe(ML_DSA_65_SECRET_KEY_BYTES);

    const msg = buildCanonicalMessage(
      filledBytes(32, 0xaa),
      filledBytes(32, 0xbb),
      filledBytes(32, 0xcc),
      filledBytes(32, 0xdd),
    );

    const sigDeliver = signMlDsa65(msg, kp.secretKey, CTX_DELIVER);
    expect(sigDeliver.length).toBe(ML_DSA_65_SIGNATURE_BYTES);
    expect(verifyMlDsa65(sigDeliver, msg, kp.publicKey, CTX_DELIVER)).toBe(true);

    const sigAccept = signMlDsa65(msg, kp.secretKey, CTX_ACCEPT);
    expect(sigAccept.length).toBe(ML_DSA_65_SIGNATURE_BYTES);
    expect(verifyMlDsa65(sigAccept, msg, kp.publicKey, CTX_ACCEPT)).toBe(true);
  });

  it('rejects 1-byte mutation in message, signature, or wrong context', () => {
    const kp = generateMlDsa65Keypair();
    const otherKp = generateMlDsa65Keypair();
    const msg = buildCanonicalMessage(
      filledBytes(32, 0x01),
      filledBytes(32, 0x02),
      filledBytes(32, 0x03),
      filledBytes(32, 0x04),
    );
    const sig = signMlDsa65(msg, kp.secretKey, CTX_DELIVER);

    expect(verifyMlDsa65(sig, msg, kp.publicKey, CTX_DELIVER)).toBe(true);

    // 1-byte mutation in message
    const mutatedMsg = new Uint8Array(msg);
    mutatedMsg[mutatedMsg.length - 1] = mutatedMsg[mutatedMsg.length - 1]! ^ 0x01;
    expect(verifyMlDsa65(sig, mutatedMsg, kp.publicKey, CTX_DELIVER)).toBe(false);

    // 1-byte mutation in signature
    const mutatedSig = new Uint8Array(sig);
    mutatedSig[42] = mutatedSig[42]! ^ 0x80;
    expect(verifyMlDsa65(mutatedSig, msg, kp.publicKey, CTX_DELIVER)).toBe(false);

    // Wrong FIPS 204 domain separation context
    expect(verifyMlDsa65(sig, msg, kp.publicKey, CTX_ACCEPT)).toBe(false);
    expect(verifyMlDsa65(sig, msg, kp.publicKey, new Uint8Array())).toBe(false);

    // Wrong public key
    expect(verifyMlDsa65(sig, msg, otherKp.publicKey, CTX_DELIVER)).toBe(false);
  });

  it('extracts Soroban contract error codes cleanly', () => {
    expect(extractContractErrorCode('HostError: Error(Contract, #6)')).toBe(6);
    expect(extractContractErrorCode('Error(Contract, #9) HashMismatch')).toBe(9);
    expect(extractContractErrorCode('HostError: Error(Crypto, InvalidInput)')).toBeNull();
  });

  it('detects Stellar S... secret seeds and ML-DSA secret keys, while allowing public artifacts', () => {
    const kp = Keypair.random();
    const secretSeed = kp.secret();
    const publicKey = kp.publicKey();

    expect(findSecretLeaks({ leak: secretSeed }).length).toBeGreaterThan(0);
    expect(() => assertNoSecretLeaks({ note: `oops ${secretSeed}` }, 'test')).toThrow(
      /Secret leak check failed/,
    );

    const fakeMlDsaSecretHex = 'ab'.repeat(ML_DSA_65_SECRET_KEY_BYTES);
    expect(findSecretLeaks({ blob: fakeMlDsaSecretHex }).length).toBeGreaterThan(0);
    expect(findSecretLeaks({ sellerSecretKey: 'not-a-seed' }).length).toBeGreaterThan(0);

    const cleanArtifact = {
      network: 'testnet',
      buyerPublicKey: publicKey,
      bellreleaseContractId: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4',
      dealIdHex: bytesToHex(filledBytes(32, 0x55)),
    };
    expect(findSecretLeaks(cleanArtifact)).toEqual([]);
    expect(() => assertNoSecretLeaks(cleanArtifact, 'clean')).not.toThrow();
  });

  it('round-trips hex utilities', () => {
    const raw = new Uint8Array([0x00, 0x0f, 0x10, 0xab, 0xff]);
    const hex = bytesToHex(raw);
    expect(hex).toBe('000f10abff');
    expect(hexToBytes(hex)).toEqual(raw);
  });
});

describe('fixtures: shipped-contract.wasm vs shipped-contract-tampered.wasm', () => {
  it('is a real Wasm module, differs from its tampered copy by strictly 1 byte, and hashes differently', async () => {
    const original = new Uint8Array(await readFile(resolve(REPO_ROOT, 'fixtures/shipped-contract.wasm')));
    const tampered = new Uint8Array(
      await readFile(resolve(REPO_ROOT, 'fixtures/shipped-contract-tampered.wasm')),
    );

    expect(Array.from(original.slice(0, 4))).toEqual([0x00, 0x61, 0x73, 0x6d]); // "\0asm"
    expect(original.length).toBe(tampered.length);
    expect(countByteDiffs(original, tampered)).toBe(1);
    expect(bytesToHex(await sha256(original))).not.toBe(bytesToHex(await sha256(tampered)));
  });
});

describe('portable PQ receipt (public fields only)', () => {
  it('passes the secret scan, verifies offline, and rejects any altered field', async () => {
    const seller = generateMlDsa65Keypair(filledBytes(32, 1));
    const buyer = generateMlDsa65Keypair(filledBytes(32, 2));
    const passphrase = 'Test SDF Network ; September 2015';
    const msg = buildCanonicalMessage(
      await sha256Utf8(passphrase),
      filledBytes(32, 4),
      filledBytes(32, 5),
      filledBytes(32, 6),
    );
    const receipt = buildPortableReceipt({
      networkPassphrase: passphrase,
      contractId: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4',
      canonicalMessage: msg,
      sellerPqPublicKey: seller.publicKey,
      deliveredSig: signMlDsa65(msg, seller.secretKey, CTX_DELIVER),
      buyerPqPublicKey: buyer.publicKey,
      acceptSig: signMlDsa65(msg, buyer.secretKey, CTX_ACCEPT),
      releaseTxHash: 'ab'.repeat(32),
    });

    expect(receipt.wasm_hash).toBe('06'.repeat(32));
    expect(findSecretLeaks(receipt)).toEqual([]);
    expect(findSecretLeaks({ ...receipt, leaked: bytesToHex(seller.secretKey) }).length).toBeGreaterThan(0);
    expect(await verifyPortableReceipt(receipt)).toBe(true);
    expect(await verifyPortableReceipt({ ...receipt, wasm_hash: '07'.repeat(32) })).toBe(false);
    expect(await verifyPortableReceipt({ ...receipt, network_passphrase: 'Public Global Stellar Network ; September 2015' })).toBe(false);
    expect(await verifyPortableReceipt({ ...receipt, accept_sig: receipt.delivered_sig })).toBe(false);
  });
});
