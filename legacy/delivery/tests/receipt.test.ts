import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTAINER_MAGIC, assertNoSecretLeaks, bytesToHex, sha256 } from '../src/crypto.js';

const DELIVERY_ROOT = resolve(import.meta.dirname, '..');
const REPO_ROOT = resolve(DELIVERY_ROOT, '..', '..');

describe('legacy/delivery/receipt.json and public artifacts integrity', () => {
  it('contains zero secrets and matches fixtures/amara-original.png, encrypted blob, and zk/ commitments', async () => {
    const receipt = JSON.parse(await readFile(resolve(DELIVERY_ROOT, 'receipt.json'), 'utf8'));
    const zkBundle = JSON.parse(
      await readFile(resolve(REPO_ROOT, 'zk/soroban_proof_bundle.json'), 'utf8'),
    );
    const zkDeployment = JSON.parse(
      await readFile(resolve(REPO_ROOT, 'zk/testnet_deployment.json'), 'utf8'),
    );
    const png = new Uint8Array(await readFile(resolve(REPO_ROOT, 'fixtures/amara-original.png')));
    const enc = new Uint8Array(
      await readFile(resolve(DELIVERY_ROOT, 'artifacts/amara-original.enc.bin')),
    );

    assertNoSecretLeaks(receipt, 'legacy/delivery/receipt.json');

    expect(receipt.schema).toBe('bellrelease-delivery-receipt-v1');
    expect(receipt.network.passphrase).toBe('Test SDF Network ; September 2015');
    expect(receipt.contract.contractId).toMatch(/^C[A-Z2-7]{55}$/);
    expect(receipt.contract.zkVerifierContractId).toBe(zkDeployment.contract.contractId);
    expect(receipt.contract.zkVerifierVkSha256Hex).toBe(zkDeployment.contract.vkSha256Hex);

    expect(bytesToHex(sha256(png))).toBe(receipt.boundArtifacts.originalPngSha256Hex);
    expect(receipt.boundArtifacts.originalPngSha256Hex).toBe(zkBundle.fixtures.original.sha256Png);
    expect(receipt.boundArtifacts.originalRgbSha256Hex).toBe(zkBundle.fixtures.original.sha256Rgb);
    expect(receipt.boundArtifacts.zkOrigCommitmentHex).toBe(zkBundle.valid.origCommitmentHex);
    expect(receipt.boundArtifacts.zkPreviewCommitmentHex).toBe(zkBundle.valid.previewCommitmentHex);

    // Ciphertext container header & digest match
    expect(Buffer.compare(Buffer.from(enc.subarray(0, CONTAINER_MAGIC.length)), Buffer.from(CONTAINER_MAGIC))).toBe(0);
    expect(enc.length).toBe(receipt.boundArtifacts.encryptedCiphertextBytes);
    expect(bytesToHex(sha256(enc))).toBe(receipt.boundArtifacts.deal1CiphertextSha256Hex);
    expect(receipt.deals.nominalPaidDeal.ciphertextSha256Hex).toBe(
      receipt.boundArtifacts.deal1CiphertextSha256Hex,
    );

    // Verify key leak audit & real failed transactions are recorded
    expect(receipt.keyLeakAudit.keyMaterialAbsentFromAllTxXdrs).toBe(true);
    expect(receipt.keyLeakAudit.keyMaterialAbsentFromCiphertext).toBe(true);
    expect(receipt.keyLeakAudit.keyMaterialAbsentFromReceipt).toBe(true);
    expect(receipt.deals.nominalPaidDeal.transactions.wrongBuyerFailedAttempt.status).toBe('FAILED');
    expect(receipt.deals.failedPaymentDeal.transactions.failedPayInsufficientBalance.status).toBe(
      'FAILED',
    );
    expect(receipt.deals.failedPaymentDeal.finalStatus).toBe('CustodyAttested');
    expect(receipt.deals.failedPaymentDeal.entitledAfterFailedPayment).toBe(false);
    expect(receipt.deals.cancelledDeal.finalStatus).toBe('Cancelled');
  });
});
