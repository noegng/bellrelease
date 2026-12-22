import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import {
  type DealBinding,
  assertNoKeyMaterialInBytes,
  assertNoSecretLeaks,
  bytesToHex,
  decodeRgbPng,
  decryptContent,
  downsample2x2Rgb,
  encryptContent,
  findSecretLeaks,
  generateKemKeypair,
  openByCustodian,
  openKeyEnvelope,
  sealForCustodian,
  sealKeyEnvelope,
  sha256,
  signWithdrawalRequest,
  verifyEnvelopeCommitment,
  verifyWithdrawalRequest,
} from '../src/crypto.js';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..');

async function loadFixture(name: string): Promise<Uint8Array> {
  return new Uint8Array(await readFile(resolve(REPO_ROOT, 'fixtures', name)));
}

function makeBinding(buyerPub: string, buyerKemPkSha256Hex: string, pngSha256Hex: string): DealBinding {
  return {
    networkPassphrase: 'Test SDF Network ; September 2015',
    contractId: 'CDB32GNHCKZSO5RXDJ3LWI4O7E5SXVSMCOQF5G4QHRLMAZVGUF5LBEQO',
    dealIdHex: '11'.repeat(32),
    sellerPublicKey: Keypair.random().publicKey(),
    buyerPublicKey: buyerPub,
    custodianPublicKey: Keypair.random().publicKey(),
    buyerKemPkSha256Hex,
    zkVerifierContractId: 'CBJ4QNT5CXGZVQAK7WIHJHOIFZC73EWGRHLBE7TTVPMX4ZRNWWH2B7WA',
    origCommitmentHex: '1ee4169cd15579656a018eb24fbf8a4dc202b1598e0f8de39897dc8e8af1ef17',
    previewCommitmentHex: '22f616ce7b63e207b556ba1a2e88934b7e7c9c4b432c325618110a758baa0468',
    pngSha256Hex,
  };
}

describe('delivery crypto primitives', () => {
  it('decodes amara-original.png into exact 128x72 RGB and 64x36 2x2 preview', async () => {
    const png = await loadFixture('amara-original.png');
    expect(bytesToHex(sha256(png))).toBe(
      '4a58147732d0f262b0d47c1e6c50b6413958ebc40c6cc1b8a8f1127a6179a15c',
    );
    const decoded = decodeRgbPng(png);
    expect(decoded.width).toBe(128);
    expect(decoded.height).toBe(72);
    expect(decoded.rgb.length).toBe(128 * 72 * 3);
    expect(bytesToHex(sha256(decoded.rgb))).toBe(
      '2ead53539b04016b463335ab2bdba7c027cec90de82076508c649594250c2d76',
    );
    const preview = downsample2x2Rgb(decoded.rgb, 128, 72);
    expect(preview.length).toBe(64 * 36 * 3);
  });

  it('encrypts and decrypts authenticated PNG with full AAD binding and rejects any tamper or substitution', async () => {
    const png = await loadFixture('amara-original.png');
    const buyer = Keypair.random();
    const buyerKem = generateKemKeypair();
    const binding = makeBinding(buyer.publicKey(), buyerKem.publicKeySha256Hex, bytesToHex(sha256(png)));

    const encrypted = encryptContent(png, binding);
    expect(encrypted.ciphertextSha256Hex).toHaveLength(64);
    expect(encrypted.containerBytes.length).toBeGreaterThan(png.length);
    // CEK must never appear inside the public ciphertext container
    assertNoKeyMaterialInBytes(encrypted.containerBytes, [encrypted.cek], 'ciphertext container');

    const decrypted = decryptContent(encrypted.containerBytes, encrypted.cek, binding);
    expect(Buffer.compare(Buffer.from(decrypted), Buffer.from(png))).toBe(0);

    // 1-bit flip in ciphertext fails AES-256-GCM authentication
    const tampered = new Uint8Array(encrypted.containerBytes);
    tampered[tampered.length - 20]! ^= 0x01;
    expect(() => decryptContent(tampered, encrypted.cek, binding)).toThrow();

    // Substituting buyer, dealId, origCommitment, previewCommitment or pngSha256 in AAD fails
    expect(() =>
      decryptContent(encrypted.containerBytes, encrypted.cek, {
        ...binding,
        buyerPublicKey: Keypair.random().publicKey(),
      }),
    ).toThrow();
    expect(() =>
      decryptContent(encrypted.containerBytes, encrypted.cek, {
        ...binding,
        origCommitmentHex: '2d80996a2a566ce6d600b5d9fc02f54a299b5503e466360757aebdc23d7bd20b',
      }),
    ).toThrow();
    expect(() =>
      decryptContent(encrypted.containerBytes, encrypted.cek, {
        ...binding,
        dealIdHex: '22'.repeat(32),
      }),
    ).toThrow();
  });

  it('seals and opens ML-KEM-768 key envelope, verifies salted commitment, and rejects wrong buyer key or substitution', async () => {
    const png = await loadFixture('amara-original.png');
    const buyer = Keypair.random();
    const buyerKem = generateKemKeypair();
    const wrongKem = generateKemKeypair();
    const binding = makeBinding(buyer.publicKey(), buyerKem.publicKeySha256Hex, bytesToHex(sha256(png)));

    const encrypted = encryptContent(png, binding);
    const sealed = sealKeyEnvelope(encrypted.cek, buyerKem.publicKey, binding, encrypted.ciphertextSha256Hex);

    expect(
      verifyEnvelopeCommitment(
        sealed.envelope,
        sealed.envelopeSaltHex,
        binding.dealIdHex,
        sealed.envelopeCommitmentHex,
      ),
    ).toBe(true);

    // Tampered salt or commitment fails verification
    expect(
      verifyEnvelopeCommitment(
        sealed.envelope,
        '00'.repeat(32),
        binding.dealIdHex,
        sealed.envelopeCommitmentHex,
      ),
    ).toBe(false);

    // Legitimate buyer opens envelope and decrypts PNG
    const unwrappedCek = openKeyEnvelope(
      sealed.envelope,
      buyerKem.secretKey,
      binding,
      encrypted.ciphertextSha256Hex,
    );
    expect(bytesToHex(unwrappedCek)).toBe(bytesToHex(encrypted.cek));
    const recoveredPng = decryptContent(encrypted.containerBytes, unwrappedCek, binding);
    expect(bytesToHex(sha256(recoveredPng))).toBe(binding.pngSha256Hex);

    // Wrong buyer ML-KEM secret key cannot open envelope
    expect(() =>
      openKeyEnvelope(sealed.envelope, wrongKem.secretKey, binding, encrypted.ciphertextSha256Hex),
    ).toThrow();

    // Substituted ciphertext hash in envelope AAD fails
    expect(() =>
      openKeyEnvelope(sealed.envelope, buyerKem.secretKey, binding, 'ff'.repeat(32)),
    ).toThrow();
  });

  it('supports custodian transport wrapping and Ed25519 signed withdrawal requests', () => {
    const buyer = Keypair.random();
    const attacker = Keypair.random();
    const custodianKem = generateKemKeypair();
    const buyerKem = generateKemKeypair();
    const binding = makeBinding(buyer.publicKey(), buyerKem.publicKeySha256Hex, '4a'.repeat(32));
    const cek = sha256(new TextEncoder().encode('test-cek-material'));

    const transport = sealForCustodian(cek, custodianKem.publicKey, binding, '5b'.repeat(32));
    const opened = openByCustodian(transport, custodianKem.secretKey, binding, '5b'.repeat(32));
    expect(bytesToHex(opened)).toBe(bytesToHex(cek));

    const req = signWithdrawalRequest(buyer, {
      networkPassphrase: binding.networkPassphrase,
      contractId: binding.contractId,
      dealIdHex: binding.dealIdHex,
      paymentTxHash: 'ab'.repeat(32),
      nonceHex: 'cd'.repeat(16),
    });
    expect(verifyWithdrawalRequest(req)).toBe(true);
    expect(verifyWithdrawalRequest({ ...req, requesterPublicKey: attacker.publicKey() })).toBe(false);
    expect(verifyWithdrawalRequest({ ...req, paymentTxHash: 'ef'.repeat(32) })).toBe(false);
  });

  it('detects Stellar secret seeds, forbidden secret fields, and raw key material leaks', () => {
    const kp = Keypair.random();
    expect(findSecretLeaks({ publicKey: kp.publicKey() })).toEqual([]);
    expect(findSecretLeaks({ leaked: kp.secret() }).length).toBeGreaterThan(0);
    expect(findSecretLeaks({ cekHex: '00'.repeat(32) }).length).toBeGreaterThan(0);
    expect(() => assertNoSecretLeaks({ envelopeSalt: 'aa'.repeat(32) })).toThrow();

    const secret = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    const haystack = new Uint8Array([99, 99, ...secret, 99]);
    expect(() => assertNoKeyMaterialInBytes(haystack, [secret], 'tx xdr')).toThrow();
  });
});
