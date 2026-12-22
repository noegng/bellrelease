import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import {
  type DealBinding,
  bytesToHex,
  decryptContent,
  encryptContent,
  generateKemKeypair,
  openKeyEnvelope,
  sealForCustodian,
  sha256,
  signWithdrawalRequest,
  verifyEnvelopeCommitment,
} from '../src/crypto.js';
import {
  type ChainFinalityReader,
  CustodianError,
  DELIVERY_STATUS,
  KeyCustodian,
  type OnChainDealSnapshot,
  type OnChainEntitlementSnapshot,
  type TxFinalityResult,
} from '../src/custodian.js';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..');

async function loadFixture(name: string): Promise<Uint8Array> {
  return new Uint8Array(await readFile(resolve(REPO_ROOT, 'fixtures', name)));
}

class InMemoryChainReader implements ChainFinalityReader {
  deals = new Map<string, OnChainDealSnapshot>();
  entitlements = new Map<string, OnChainEntitlementSnapshot>();
  txs = new Map<string, TxFinalityResult>();

  async getDeal(_contractId: string, dealIdHex: string): Promise<OnChainDealSnapshot | null> {
    return this.deals.get(dealIdHex) ?? null;
  }

  async getEntitlement(
    _contractId: string,
    dealIdHex: string,
  ): Promise<OnChainEntitlementSnapshot | null> {
    return this.entitlements.get(dealIdHex) ?? null;
  }

  async getTransactionFinality(txHash: string): Promise<TxFinalityResult> {
    return this.txs.get(txHash) ?? { status: 'NOT_FOUND' };
  }
}

describe('KeyCustodian independent verification, finality gating, and crash recovery', () => {
  async function setupScenario() {
    const png = await loadFixture('amara-original.png');
    const retouched = await loadFixture('amara-retouched.png');
    const seller = Keypair.random();
    const buyer = Keypair.random();
    const wrongBuyer = Keypair.random();
    const custodianKp = Keypair.random();
    const buyerKem = generateKemKeypair();
    const custodianKem = generateKemKeypair();
    const chain = new InMemoryChainReader();
    const custodian = new KeyCustodian(custodianKp.publicKey(), custodianKem, chain);

    const binding: DealBinding = {
      networkPassphrase: 'Test SDF Network ; September 2015',
      contractId: 'CDB32GNHCKZSO5RXDJ3LWI4O7E5SXVSMCOQF5G4QHRLMAZVGUF5LBEQO',
      dealIdHex: 'aa'.repeat(32),
      sellerPublicKey: seller.publicKey(),
      buyerPublicKey: buyer.publicKey(),
      custodianPublicKey: custodianKp.publicKey(),
      buyerKemPkSha256Hex: buyerKem.publicKeySha256Hex,
      zkVerifierContractId: 'CBJ4QNT5CXGZVQAK7WIHJHOIFZC73EWGRHLBE7TTVPMX4ZRNWWH2B7WA',
      origCommitmentHex: '1ee4169cd15579656a018eb24fbf8a4dc202b1598e0f8de39897dc8e8af1ef17',
      previewCommitmentHex: '22f616ce7b63e207b556ba1a2e88934b7e7c9c4b432c325618110a758baa0468',
      pngSha256Hex: bytesToHex(sha256(png)),
    };

    const encrypted = encryptContent(png, binding);
    const token = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
    const amountStroops = 250_000_000n;

    chain.deals.set(binding.dealIdHex, {
      dealIdHex: binding.dealIdHex,
      seller: binding.sellerPublicKey,
      buyer: binding.buyerPublicKey,
      custodian: binding.custodianPublicKey,
      token,
      amountStroops,
      zkVerifier: binding.zkVerifierContractId,
      origCommitmentHex: binding.origCommitmentHex,
      previewCommitmentHex: binding.previewCommitmentHex,
      pngSha256Hex: binding.pngSha256Hex,
      ciphertextSha256Hex: encrypted.ciphertextSha256Hex,
      buyerKemPkSha256Hex: binding.buyerKemPkSha256Hex,
      zkVerified: true,
      expiryLedger: 7_000_000,
      status: DELIVERY_STATUS.OfferOpen,
      envelopeCommitmentHex: null,
      attestedLedger: null,
      paidLedger: null,
      entitled: false,
    });

    return {
      png,
      retouched,
      seller,
      buyer,
      wrongBuyer,
      custodianKp,
      buyerKem,
      custodianKem,
      chain,
      custodian,
      binding,
      encrypted,
      token,
      amountStroops,
    };
  }

  it('refuses custody intake if plaintext PNG is substituted or ciphertext is tampered or ZK not verified', async () => {
    const s = await setupScenario();

    // 1. Tampered ciphertext fails
    const badCipher = new Uint8Array(s.encrypted.containerBytes);
    badCipher[badCipher.length - 10]! ^= 0xff;
    const sealedCek = sealForCustodian(
      s.encrypted.cek,
      s.custodianKem.publicKey,
      s.binding,
      s.encrypted.ciphertextSha256Hex,
    );
    await expect(
      s.custodian.verifyAndAcceptCustody({
        binding: s.binding,
        token: s.token,
        amountStroops: s.amountStroops,
        containerBytes: badCipher,
        ciphertextSha256Hex: s.encrypted.ciphertextSha256Hex,
        buyerKemPublicKey: s.buyerKem.publicKey,
        sealedCekForCustodian: sealedCek,
        expectedRgbSha256Hex: '2ead53539b04016b463335ab2bdba7c027cec90de82076508c649594250c2d76',
      }),
    ).rejects.toMatchObject({ code: 'CIPHERTEXT_HASH_MISMATCH' });

    // 2. Substituted retouched PNG encrypted under original pngSha256Hex fails
    const retouchedEnc = encryptContent(s.retouched, s.binding);
    const deal = s.chain.deals.get(s.binding.dealIdHex)!;
    s.chain.deals.set(s.binding.dealIdHex, {
      ...deal,
      ciphertextSha256Hex: retouchedEnc.ciphertextSha256Hex,
    });
    const sealedRetouchedCek = sealForCustodian(
      retouchedEnc.cek,
      s.custodianKem.publicKey,
      s.binding,
      retouchedEnc.ciphertextSha256Hex,
    );
    await expect(
      s.custodian.verifyAndAcceptCustody({
        binding: s.binding,
        token: s.token,
        amountStroops: s.amountStroops,
        containerBytes: retouchedEnc.containerBytes,
        ciphertextSha256Hex: retouchedEnc.ciphertextSha256Hex,
        buyerKemPublicKey: s.buyerKem.publicKey,
        sealedCekForCustodian: sealedRetouchedCek,
        expectedRgbSha256Hex: '2ead53539b04016b463335ab2bdba7c027cec90de82076508c649594250c2d76',
      }),
    ).rejects.toMatchObject({ code: 'PNG_HASH_MISMATCH' });

    // 3. Unverified ZK flag on-chain fails
    s.chain.deals.set(s.binding.dealIdHex, {
      ...deal,
      zkVerified: false,
    });
    await expect(
      s.custodian.verifyAndAcceptCustody({
        binding: s.binding,
        token: s.token,
        amountStroops: s.amountStroops,
        containerBytes: s.encrypted.containerBytes,
        ciphertextSha256Hex: s.encrypted.ciphertextSha256Hex,
        buyerKemPublicKey: s.buyerKem.publicKey,
        sealedCekForCustodian: sealedCek,
      }),
    ).rejects.toMatchObject({ code: 'ZK_NOT_VERIFIED_ON_CHAIN' });
  });

  it('withholds key before finality, rejects failed tx, wrong buyer, replay, and supports interruption recovery', async () => {
    const s = await setupScenario();
    const sealedCek = sealForCustodian(
      s.encrypted.cek,
      s.custodianKem.publicKey,
      s.binding,
      s.encrypted.ciphertextSha256Hex,
    );

    const attestation = await s.custodian.verifyAndAcceptCustody({
      binding: s.binding,
      token: s.token,
      amountStroops: s.amountStroops,
      containerBytes: s.encrypted.containerBytes,
      ciphertextSha256Hex: s.encrypted.ciphertextSha256Hex,
      buyerKemPublicKey: s.buyerKem.publicKey,
      sealedCekForCustodian: sealedCek,
      expectedRgbSha256Hex: '2ead53539b04016b463335ab2bdba7c027cec90de82076508c649594250c2d76',
    });

    // Simulate on-chain attest_custody
    const deal = s.chain.deals.get(s.binding.dealIdHex)!;
    s.chain.deals.set(s.binding.dealIdHex, {
      ...deal,
      status: DELIVERY_STATUS.CustodyAttested,
      envelopeCommitmentHex: attestation.envelopeCommitmentHex,
      attestedLedger: 6_400_001,
    });

    // A. Before payment: unconfirmed tx rejected -> NO key released
    const unconfirmedReq = signWithdrawalRequest(s.buyer, {
      networkPassphrase: s.binding.networkPassphrase,
      contractId: s.binding.contractId,
      dealIdHex: s.binding.dealIdHex,
      paymentTxHash: '01'.repeat(32),
      nonceHex: '10'.repeat(16),
    });
    await expect(s.custodian.withdrawKeyEnvelope(unconfirmedReq)).rejects.toMatchObject({
      code: 'TX_NOT_CONFIRMED',
    });

    // B. Failed payment tx on-chain rejected -> NO key released
    const failedHash = '02'.repeat(32);
    s.chain.txs.set(failedHash, { status: 'FAILED', ledger: 6_400_002 });
    const failedReq = signWithdrawalRequest(s.buyer, {
      networkPassphrase: s.binding.networkPassphrase,
      contractId: s.binding.contractId,
      dealIdHex: s.binding.dealIdHex,
      paymentTxHash: failedHash,
      nonceHex: '11'.repeat(16),
    });
    await expect(s.custodian.withdrawKeyEnvelope(failedReq)).rejects.toMatchObject({
      code: 'TX_FAILED_ON_CHAIN',
    });

    // C. Finalize payment on-chain atomically
    const paidHash = '03'.repeat(32);
    const paidLedger = 6_400_005;
    s.chain.txs.set(paidHash, { status: 'SUCCESS', ledger: paidLedger });
    s.chain.deals.set(s.binding.dealIdHex, {
      ...s.chain.deals.get(s.binding.dealIdHex)!,
      status: DELIVERY_STATUS.PaidAndEntitled,
      paidLedger,
      entitled: true,
    });
    s.chain.entitlements.set(s.binding.dealIdHex, {
      recipient: s.binding.buyerPublicKey,
      buyerKemPkSha256Hex: s.binding.buyerKemPkSha256Hex,
      ciphertextSha256Hex: s.encrypted.ciphertextSha256Hex,
      envelopeCommitmentHex: attestation.envelopeCommitmentHex,
      grantedLedger: paidLedger,
    });

    // D. Wrong buyer rejected even after real buyer paid!
    const wrongBuyerReq = signWithdrawalRequest(s.wrongBuyer, {
      networkPassphrase: s.binding.networkPassphrase,
      contractId: s.binding.contractId,
      dealIdHex: s.binding.dealIdHex,
      paymentTxHash: paidHash,
      nonceHex: '12'.repeat(16),
    });
    await expect(s.custodian.withdrawKeyEnvelope(wrongBuyerReq)).rejects.toMatchObject({
      code: 'WRONG_BUYER',
    });

    // E. Nominal withdrawal succeeds and decrypts exact original PNG
    const validReq = signWithdrawalRequest(s.buyer, {
      networkPassphrase: s.binding.networkPassphrase,
      contractId: s.binding.contractId,
      dealIdHex: s.binding.dealIdHex,
      paymentTxHash: paidHash,
      nonceHex: '13'.repeat(16),
    });
    const delivered = await s.custodian.withdrawKeyEnvelope(validReq);
    expect(delivered.verifiedLedger).toBe(paidLedger);
    expect(
      verifyEnvelopeCommitment(
        delivered.keyEnvelope,
        delivered.envelopeSaltHex,
        s.binding.dealIdHex,
        attestation.envelopeCommitmentHex,
      ),
    ).toBe(true);
    const cek = openKeyEnvelope(
      delivered.keyEnvelope,
      s.buyerKem.secretKey,
      s.binding,
      s.encrypted.ciphertextSha256Hex,
    );
    const decryptedPng = decryptContent(s.encrypted.containerBytes, cek, s.binding);
    expect(Buffer.compare(Buffer.from(decryptedPng), Buffer.from(s.png))).toBe(0);

    // F. Replay of exact same withdrawal request (same nonce) is rejected
    await expect(s.custodian.withdrawKeyEnvelope(validReq)).rejects.toBeInstanceOf(CustodianError);
    await expect(s.custodian.withdrawKeyEnvelope(validReq)).rejects.toMatchObject({
      code: 'REPLAYED_WITHDRAWAL_NONCE',
    });

    // G. Interruption / crash recovery: custodian restarts from vault snapshot AND buyer retries with fresh nonce
    const vaultSnapshot = s.custodian.exportVaultSnapshot();
    const restartedCustodian = KeyCustodian.fromVaultSnapshot(
      s.custodianKp.publicKey(),
      s.custodianKem,
      s.chain,
      vaultSnapshot,
    );
    const recoveryReq = signWithdrawalRequest(s.buyer, {
      networkPassphrase: s.binding.networkPassphrase,
      contractId: s.binding.contractId,
      dealIdHex: s.binding.dealIdHex,
      paymentTxHash: paidHash,
      nonceHex: '14'.repeat(16),
    });
    const recovered = await restartedCustodian.withdrawKeyEnvelope(recoveryReq);
    expect(recovered.envelopeSaltHex).toBe(delivered.envelopeSaltHex);
    expect(recovered.keyEnvelope).toEqual(delivered.keyEnvelope);
    const recoveredCek = openKeyEnvelope(
      recovered.keyEnvelope,
      s.buyerKem.secretKey,
      s.binding,
      s.encrypted.ciphertextSha256Hex,
    );
    const recoveredPng = decryptContent(s.encrypted.containerBytes, recoveredCek, s.binding);
    expect(Buffer.compare(Buffer.from(recoveredPng), Buffer.from(s.png))).toBe(0);
  });

  it('rejects cancelled deal, mismatched ledger tx hash, and detects custodian envelope equivocation', async () => {
    const s = await setupScenario();
    const sealedCek = sealForCustodian(
      s.encrypted.cek,
      s.custodianKem.publicKey,
      s.binding,
      s.encrypted.ciphertextSha256Hex,
    );
    const att = await s.custodian.verifyAndAcceptCustody({
      binding: s.binding,
      token: s.token,
      amountStroops: s.amountStroops,
      containerBytes: s.encrypted.containerBytes,
      ciphertextSha256Hex: s.encrypted.ciphertextSha256Hex,
      buyerKemPublicKey: s.buyerKem.publicKey,
      sealedCekForCustodian: sealedCek,
    });

    // Cancelled deal refuses withdrawal even if an unrelated tx succeeded
    const otherTxHash = '09'.repeat(32);
    s.chain.txs.set(otherTxHash, { status: 'SUCCESS', ledger: 6_500_000 });
    s.chain.deals.set(s.binding.dealIdHex, {
      ...s.chain.deals.get(s.binding.dealIdHex)!,
      status: DELIVERY_STATUS.Cancelled,
      envelopeCommitmentHex: att.envelopeCommitmentHex,
    });
    const reqCancel = signWithdrawalRequest(s.buyer, {
      networkPassphrase: s.binding.networkPassphrase,
      contractId: s.binding.contractId,
      dealIdHex: s.binding.dealIdHex,
      paymentTxHash: otherTxHash,
      nonceHex: '20'.repeat(16),
    });
    await expect(s.custodian.withdrawKeyEnvelope(reqCancel)).rejects.toMatchObject({
      code: 'NOT_ENTITLED_ON_CHAIN',
    });

    // Paid at ledger 6_500_010, but requester supplies unrelated tx from ledger 6_500_000 -> LEDGER_MISMATCH
    s.chain.deals.set(s.binding.dealIdHex, {
      ...s.chain.deals.get(s.binding.dealIdHex)!,
      status: DELIVERY_STATUS.PaidAndEntitled,
      paidLedger: 6_500_010,
      entitled: true,
    });
    s.chain.entitlements.set(s.binding.dealIdHex, {
      recipient: s.binding.buyerPublicKey,
      buyerKemPkSha256Hex: s.binding.buyerKemPkSha256Hex,
      ciphertextSha256Hex: s.encrypted.ciphertextSha256Hex,
      envelopeCommitmentHex: att.envelopeCommitmentHex,
      grantedLedger: 6_500_010,
    });
    const reqWrongLedger = signWithdrawalRequest(s.buyer, {
      networkPassphrase: s.binding.networkPassphrase,
      contractId: s.binding.contractId,
      dealIdHex: s.binding.dealIdHex,
      paymentTxHash: otherTxHash,
      nonceHex: '21'.repeat(16),
    });
    await expect(s.custodian.withdrawKeyEnvelope(reqWrongLedger)).rejects.toMatchObject({
      code: 'LEDGER_MISMATCH',
    });

    // If a malicious custodian swaps envelope bytes after payment, buyer's commitment check catches it
    const realTxHash = '0a'.repeat(32);
    s.chain.txs.set(realTxHash, { status: 'SUCCESS', ledger: 6_500_010 });
    const reqOk = signWithdrawalRequest(s.buyer, {
      networkPassphrase: s.binding.networkPassphrase,
      contractId: s.binding.contractId,
      dealIdHex: s.binding.dealIdHex,
      paymentTxHash: realTxHash,
      nonceHex: '22'.repeat(16),
    });
    const delivered = await s.custodian.withdrawKeyEnvelope(reqOk);
    const tamperedEnvelope = {
      ...delivered.keyEnvelope,
      wrappedCekHex: 'ff'.repeat(32),
    };
    expect(
      verifyEnvelopeCommitment(
        tamperedEnvelope,
        delivered.envelopeSaltHex,
        s.binding.dealIdHex,
        att.envelopeCommitmentHex,
      ),
    ).toBe(false);
  });
});
