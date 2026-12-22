import {
  type DealBinding,
  type KemKeypair,
  type KeyEnvelope,
  type WithdrawalRequest,
  bytesToHex,
  decodeRgbPng,
  decryptContent,
  downsample2x2Rgb,
  openByCustodian,
  sealKeyEnvelope,
  sha256,
  verifyWithdrawalRequest,
} from './crypto.js';

export const DELIVERY_STATUS = {
  OfferOpen: 1,
  CustodyAttested: 2,
  PaidAndEntitled: 3,
  Cancelled: 4,
} as const;

export type DeliveryStatusCode = (typeof DELIVERY_STATUS)[keyof typeof DELIVERY_STATUS];

export interface OnChainDealSnapshot {
  dealIdHex: string;
  seller: string;
  buyer: string;
  custodian: string;
  token: string;
  amountStroops: bigint;
  zkVerifier: string;
  origCommitmentHex: string;
  previewCommitmentHex: string;
  pngSha256Hex: string;
  ciphertextSha256Hex: string;
  buyerKemPkSha256Hex: string;
  zkVerified: boolean;
  expiryLedger: number;
  status: DeliveryStatusCode;
  envelopeCommitmentHex: string | null;
  attestedLedger: number | null;
  paidLedger: number | null;
  entitled: boolean;
}

export interface OnChainEntitlementSnapshot {
  recipient: string;
  buyerKemPkSha256Hex: string;
  ciphertextSha256Hex: string;
  envelopeCommitmentHex: string;
  grantedLedger: number;
}

export type TxFinalityResult =
  | { status: 'NOT_FOUND' }
  | { status: 'FAILED'; ledger?: number }
  | { status: 'SUCCESS'; ledger: number };

export interface ChainFinalityReader {
  getDeal(contractId: string, dealIdHex: string): Promise<OnChainDealSnapshot | null>;
  getEntitlement(contractId: string, dealIdHex: string): Promise<OnChainEntitlementSnapshot | null>;
  getTransactionFinality(txHash: string): Promise<TxFinalityResult>;
}

export type CustodianErrorCode =
  | 'DEAL_NOT_FOUND_ON_CHAIN'
  | 'DEAL_STATE_INVALID'
  | 'ZK_NOT_VERIFIED_ON_CHAIN'
  | 'ON_CHAIN_BINDING_MISMATCH'
  | 'CIPHERTEXT_HASH_MISMATCH'
  | 'BUYER_KEM_PK_HASH_MISMATCH'
  | 'DECRYPTION_FAILED'
  | 'PNG_HASH_MISMATCH'
  | 'PNG_DECODE_FAILED'
  | 'RGB_HASH_MISMATCH'
  | 'UNKNOWN_DEAL'
  | 'INVALID_REQUESTER_SIGNATURE'
  | 'WRONG_BUYER'
  | 'REPLAYED_WITHDRAWAL_NONCE'
  | 'TX_NOT_CONFIRMED'
  | 'TX_FAILED_ON_CHAIN'
  | 'NOT_ENTITLED_ON_CHAIN'
  | 'LEDGER_MISMATCH';

export class CustodianError extends Error {
  readonly code: CustodianErrorCode;

  constructor(code: CustodianErrorCode, message: string) {
    super(`[${code}] ${message}`);
    this.name = 'CustodianError';
    this.code = code;
  }
}

export interface CustodyIntakeRequest {
  binding: DealBinding;
  token: string;
  amountStroops: bigint;
  containerBytes: Uint8Array;
  ciphertextSha256Hex: string;
  buyerKemPublicKey: Uint8Array;
  sealedCekForCustodian: KeyEnvelope;
  expectedRgbSha256Hex?: string;
}

export interface CustodyAttestationOutput {
  envelopeCommitmentHex: string;
  verifiedPngBytes: number;
  verifiedImageWidth: number;
  verifiedImageHeight: number;
  verifiedRgbSha256Hex: string;
  verifiedPreviewRgbSha256Hex: string;
}

export interface KeyDeliveryOutput {
  keyEnvelope: KeyEnvelope;
  envelopeSaltHex: string;
  verifiedLedger: number;
  verifiedPaymentTxHash: string;
}

interface StoredCustodyRecord {
  binding: DealBinding;
  token: string;
  amountStroops: string;
  ciphertextSha256Hex: string;
  envelopeCommitmentHex: string;
  keyEnvelope: KeyEnvelope;
  envelopeSaltHex: string;
  consumedNonces: string[];
}

export interface CustodianVaultSnapshot {
  version: 'bellrelease-custodian-vault-v1';
  custodianPublicKey: string;
  records: StoredCustodyRecord[];
}

/**
 * Explicit Independent Verifying Key Custodian.
 *
 * Trust boundary:
 * - Verifies encrypted content, PNG hash, 128x72 RGB structure, and on-chain ZK-verified deal
 *   before committing `envelopeCommitmentHex` via `attest_custody`.
 * - Holds `(keyEnvelope, envelopeSaltHex)` strictly OFF-CHAIN.
 * - Releases the envelope ONLY after verifying BOTH transaction finality (`SUCCESS`) AND live
 *   finalized on-chain `PaidAndEntitled` + `KeyEntitlement` state via Soroban RPC.
 */
export class KeyCustodian {
  private readonly records = new Map<string, StoredCustodyRecord>();

  constructor(
    public readonly custodianPublicKey: string,
    private readonly custodianKem: KemKeypair,
    private readonly chain: ChainFinalityReader,
  ) {}

  static fromVaultSnapshot(
    custodianPublicKey: string,
    custodianKem: KemKeypair,
    chain: ChainFinalityReader,
    snapshot: CustodianVaultSnapshot,
  ): KeyCustodian {
    if (snapshot.custodianPublicKey !== custodianPublicKey) {
      throw new Error('Vault snapshot custodian key mismatch');
    }
    const instance = new KeyCustodian(custodianPublicKey, custodianKem, chain);
    for (const rec of snapshot.records) {
      instance.records.set(rec.binding.dealIdHex, {
        ...rec,
        consumedNonces: [...rec.consumedNonces],
      });
    }
    return instance;
  }

  exportVaultSnapshot(): CustodianVaultSnapshot {
    return {
      version: 'bellrelease-custodian-vault-v1',
      custodianPublicKey: this.custodianPublicKey,
      records: Array.from(this.records.values()).map((r) => ({
        ...r,
        consumedNonces: [...r.consumedNonces],
      })),
    };
  }

  async verifyAndAcceptCustody(intake: CustodyIntakeRequest): Promise<CustodyAttestationOutput> {
    const { binding } = intake;

    // 1. Verify ciphertext digest matches claimed digest.
    const actualCtHash = bytesToHex(sha256(intake.containerBytes));
    if (actualCtHash !== intake.ciphertextSha256Hex) {
      throw new CustodianError(
        'CIPHERTEXT_HASH_MISMATCH',
        `Ciphertext SHA-256 mismatch: expected ${intake.ciphertextSha256Hex}, got ${actualCtHash}`,
      );
    }

    // 2. Verify buyer ML-KEM-768 public key matches on-chain hash.
    const actualBuyerKemHash = bytesToHex(sha256(intake.buyerKemPublicKey));
    if (actualBuyerKemHash !== binding.buyerKemPkSha256Hex) {
      throw new CustodianError(
        'BUYER_KEM_PK_HASH_MISMATCH',
        'Buyer ML-KEM-768 public key SHA-256 does not match binding',
      );
    }

    // 3. Verify on-chain deal exists, is OfferOpen, ZK-verified, and matches every binding field.
    const onChain = await this.chain.getDeal(binding.contractId, binding.dealIdHex);
    if (!onChain) {
      throw new CustodianError('DEAL_NOT_FOUND_ON_CHAIN', `Deal ${binding.dealIdHex} not found on-chain`);
    }
    if (onChain.status !== DELIVERY_STATUS.OfferOpen) {
      throw new CustodianError(
        'DEAL_STATE_INVALID',
        `Expected OfferOpen (1), got status=${onChain.status}`,
      );
    }
    if (!onChain.zkVerified) {
      throw new CustodianError('ZK_NOT_VERIFIED_ON_CHAIN', 'On-chain deal does not have zk_verified=true');
    }
    this.assertDealMatchesBinding(onChain, binding, intake.token, intake.amountStroops, intake.ciphertextSha256Hex);

    // 4. Open CEK sent by seller over off-chain ML-KEM transport, decrypt authenticated PNG.
    let cek: Uint8Array;
    let decryptedPng: Uint8Array;
    try {
      cek = openByCustodian(
        intake.sealedCekForCustodian,
        this.custodianKem.secretKey,
        binding,
        intake.ciphertextSha256Hex,
      );
      decryptedPng = decryptContent(intake.containerBytes, cek, binding);
    } catch (err) {
      throw new CustodianError(
        'DECRYPTION_FAILED',
        `Failed to unwrap CEK or authenticate ciphertext: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    // 5. Verify decrypted PNG matches bound png_sha256.
    const actualPngHash = bytesToHex(sha256(decryptedPng));
    if (actualPngHash !== binding.pngSha256Hex) {
      throw new CustodianError(
        'PNG_HASH_MISMATCH',
        `Decrypted PNG SHA-256 ${actualPngHash} !== bound ${binding.pngSha256Hex}`,
      );
    }

    // 6. Verify PNG structure (128x72 8-bit RGB) and 2x2 preview derivation.
    let width: number;
    let height: number;
    let rgb: Uint8Array;
    try {
      const decoded = decodeRgbPng(decryptedPng);
      width = decoded.width;
      height = decoded.height;
      rgb = decoded.rgb;
    } catch (err) {
      throw new CustodianError(
        'PNG_DECODE_FAILED',
        `PNG decode failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (width !== 128 || height !== 72) {
      throw new CustodianError(
        'PNG_DECODE_FAILED',
        `Expected 128x72 RGB image matching ZK circuit, got ${width}x${height}`,
      );
    }
    const verifiedRgbSha256Hex = bytesToHex(sha256(rgb));
    if (intake.expectedRgbSha256Hex && verifiedRgbSha256Hex !== intake.expectedRgbSha256Hex) {
      throw new CustodianError(
        'RGB_HASH_MISMATCH',
        `Decoded RGB SHA-256 ${verifiedRgbSha256Hex} !== expected ${intake.expectedRgbSha256Hex}`,
      );
    }
    const previewRgb = downsample2x2Rgb(rgb, width, height);
    const verifiedPreviewRgbSha256Hex = bytesToHex(sha256(previewRgb));

    // 7. Seal CEK specifically for buyer's ML-KEM-768 public key; keep envelope strictly off-chain.
    const sealed = sealKeyEnvelope(cek, intake.buyerKemPublicKey, binding, intake.ciphertextSha256Hex);

    this.records.set(binding.dealIdHex, {
      binding: { ...binding },
      token: intake.token,
      amountStroops: intake.amountStroops.toString(),
      ciphertextSha256Hex: intake.ciphertextSha256Hex,
      envelopeCommitmentHex: sealed.envelopeCommitmentHex,
      keyEnvelope: sealed.envelope,
      envelopeSaltHex: sealed.envelopeSaltHex,
      consumedNonces: [],
    });

    return {
      envelopeCommitmentHex: sealed.envelopeCommitmentHex,
      verifiedPngBytes: decryptedPng.length,
      verifiedImageWidth: width,
      verifiedImageHeight: height,
      verifiedRgbSha256Hex,
      verifiedPreviewRgbSha256Hex,
    };
  }

  async withdrawKeyEnvelope(request: WithdrawalRequest): Promise<KeyDeliveryOutput> {
    const record = this.records.get(request.dealIdHex);
    if (!record) {
      throw new CustodianError('UNKNOWN_DEAL', `No custody record for deal ${request.dealIdHex}`);
    }
    if (!verifyWithdrawalRequest(request)) {
      throw new CustodianError('INVALID_REQUESTER_SIGNATURE', 'Invalid Ed25519 signature on withdrawal request');
    }
    if (
      request.networkPassphrase !== record.binding.networkPassphrase ||
      request.contractId !== record.binding.contractId
    ) {
      throw new CustodianError('ON_CHAIN_BINDING_MISMATCH', 'Withdrawal request network/contract mismatch');
    }
    if (request.requesterPublicKey !== record.binding.buyerPublicKey) {
      throw new CustodianError(
        'WRONG_BUYER',
        `Requester ${request.requesterPublicKey} is not bound buyer ${record.binding.buyerPublicKey}`,
      );
    }
    if (record.consumedNonces.includes(request.nonceHex)) {
      throw new CustodianError(
        'REPLAYED_WITHDRAWAL_NONCE',
        `Withdrawal nonce ${request.nonceHex} was already used`,
      );
    }

    // Independently check transaction finality via RPC before releasing anything.
    const txFinality = await this.chain.getTransactionFinality(request.paymentTxHash);
    if (txFinality.status === 'NOT_FOUND') {
      throw new CustodianError(
        'TX_NOT_CONFIRMED',
        `Payment transaction ${request.paymentTxHash} is not finalized on-chain`,
      );
    }
    if (txFinality.status === 'FAILED') {
      throw new CustodianError(
        'TX_FAILED_ON_CHAIN',
        `Payment transaction ${request.paymentTxHash} FAILED on-chain; key withheld`,
      );
    }

    // Independently verify finalized on-chain deal + irrevocable entitlement.
    const onChainDeal = await this.chain.getDeal(record.binding.contractId, record.binding.dealIdHex);
    if (!onChainDeal || onChainDeal.status !== DELIVERY_STATUS.PaidAndEntitled || !onChainDeal.entitled) {
      throw new CustodianError(
        'NOT_ENTITLED_ON_CHAIN',
        'On-chain deal is not in PaidAndEntitled state',
      );
    }
    if (onChainDeal.paidLedger !== txFinality.ledger) {
      throw new CustodianError(
        'LEDGER_MISMATCH',
        `Deal paid_ledger (${String(onChainDeal.paidLedger)}) !== confirmed tx ledger (${txFinality.ledger})`,
      );
    }
    if (onChainDeal.envelopeCommitmentHex !== record.envelopeCommitmentHex) {
      throw new CustodianError(
        'ON_CHAIN_BINDING_MISMATCH',
        'On-chain envelope_commitment does not match custodian vault record',
      );
    }
    this.assertDealMatchesBinding(
      onChainDeal,
      record.binding,
      record.token,
      BigInt(record.amountStroops),
      record.ciphertextSha256Hex,
    );

    const entitlement = await this.chain.getEntitlement(record.binding.contractId, record.binding.dealIdHex);
    if (
      !entitlement ||
      entitlement.recipient !== record.binding.buyerPublicKey ||
      entitlement.buyerKemPkSha256Hex !== record.binding.buyerKemPkSha256Hex ||
      entitlement.ciphertextSha256Hex !== record.ciphertextSha256Hex ||
      entitlement.envelopeCommitmentHex !== record.envelopeCommitmentHex ||
      entitlement.grantedLedger !== txFinality.ledger
    ) {
      throw new CustodianError(
        'NOT_ENTITLED_ON_CHAIN',
        'On-chain KeyEntitlement missing or mismatched',
      );
    }

    record.consumedNonces.push(request.nonceHex);

    return {
      keyEnvelope: { ...record.keyEnvelope },
      envelopeSaltHex: record.envelopeSaltHex,
      verifiedLedger: txFinality.ledger,
      verifiedPaymentTxHash: request.paymentTxHash,
    };
  }

  private assertDealMatchesBinding(
    deal: OnChainDealSnapshot,
    binding: DealBinding,
    token: string,
    amountStroops: bigint,
    ciphertextSha256Hex: string,
  ): void {
    const checks: Array<[string, unknown, unknown]> = [
      ['seller', deal.seller, binding.sellerPublicKey],
      ['buyer', deal.buyer, binding.buyerPublicKey],
      ['custodian', deal.custodian, this.custodianPublicKey],
      ['custodianBinding', binding.custodianPublicKey, this.custodianPublicKey],
      ['token', deal.token, token],
      ['amount', deal.amountStroops, amountStroops],
      ['zkVerifier', deal.zkVerifier, binding.zkVerifierContractId],
      ['origCommitment', deal.origCommitmentHex, binding.origCommitmentHex],
      ['previewCommitment', deal.previewCommitmentHex, binding.previewCommitmentHex],
      ['pngSha256', deal.pngSha256Hex, binding.pngSha256Hex],
      ['ciphertextSha256', deal.ciphertextSha256Hex, ciphertextSha256Hex],
      ['buyerKemPkSha256', deal.buyerKemPkSha256Hex, binding.buyerKemPkSha256Hex],
    ];
    for (const [field, actual, expected] of checks) {
      if (actual !== expected) {
        throw new CustodianError(
          'ON_CHAIN_BINDING_MISMATCH',
          `Field ${field} mismatch: on-chain=${String(actual)} expected=${String(expected)}`,
        );
      }
    }
  }
}
