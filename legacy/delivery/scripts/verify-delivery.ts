import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Contract, Keypair, rpc, scValToNative, Address } from '@stellar/stellar-sdk';
import {
  type DealBinding,
  assertNoKeyMaterialInBytes,
  assertNoSecretLeaks,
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
import {
  type Groth16ProofHex,
  SorobanRpcFinalityReader,
  buildCancelDealOp,
  buildCreateDealOp,
  buildPayAndGrantOp,
  extractContractErrorCode,
  scBytesHex,
  simulateOperation,
} from '../src/soroban.js';

const DELIVERY_ROOT = resolve(import.meta.dirname, '..');
const REPO_ROOT = resolve(DELIVERY_ROOT, '..', '..');

interface Receipt {
  schema: string;
  network: {
    passphrase: string;
    rpcUrl: string;
    horizonUrl: string;
  };
  contract: {
    contractId: string;
    wasmHashHex: string;
    tokenContractId: string;
    zkVerifierContractId: string;
    transactions: Record<string, { hash: string; ledger: number; status: 'SUCCESS' | 'FAILED' }>;
  };
  disposableTestnetAccounts: {
    sellerPublicKey: string;
    buyerPublicKey: string;
    custodianPublicKey: string;
    wrongBuyerPublicKey: string;
    brokeBuyerPublicKey: string;
    buyerKemPkSha256Hex: string;
  };
  boundArtifacts: {
    originalPngFile: string;
    originalPngSha256Hex: string;
    originalRgbSha256Hex: string;
    zkOrigCommitmentHex: string;
    zkPreviewCommitmentHex: string;
    encryptedCiphertextFile: string;
    deal1CiphertextSha256Hex: string;
  };
  deals: {
    nominalPaidDeal: {
      dealIdHex: string;
      buyerPublicKey: string;
      amountStroops: string;
      expiryLedger: number;
      ciphertextSha256Hex: string;
      envelopeCommitmentHex: string;
      transactions: {
        createDeal: { hash: string; ledger: number; status: 'SUCCESS' | 'FAILED' };
        attestCustody: { hash: string; ledger: number; status: 'SUCCESS' | 'FAILED' };
        wrongBuyerFailedAttempt: { hash: string; ledger: number; status: 'SUCCESS' | 'FAILED' };
        payAndGrantKeyRight: { hash: string; ledger: number; status: 'SUCCESS' | 'FAILED' };
      };
    };
    failedPaymentDeal: {
      dealIdHex: string;
      buyerPublicKey: string;
      amountStroops: string;
      expiryLedger: number;
      ciphertextSha256Hex: string;
      envelopeCommitmentHex: string;
      transactions: {
        createDeal: { hash: string; ledger: number; status: 'SUCCESS' | 'FAILED' };
        attestCustody: { hash: string; ledger: number; status: 'SUCCESS' | 'FAILED' };
        drainBuyerBalance: { hash: string; ledger: number; status: 'SUCCESS' | 'FAILED' };
        failedPayInsufficientBalance: { hash: string; ledger: number; status: 'SUCCESS' | 'FAILED' };
      };
    };
    cancelledDeal: {
      dealIdHex: string;
      buyerPublicKey: string;
      amountStroops: string;
      expiryLedger: number;
      ciphertextSha256Hex: string;
      envelopeCommitmentHex: string;
      transactions: {
        createDeal: { hash: string; ledger: number; status: 'SUCCESS' | 'FAILED' };
        attestCustody: { hash: string; ledger: number; status: 'SUCCESS' | 'FAILED' };
        cancelDeal: { hash: string; ledger: number; status: 'SUCCESS' | 'FAILED' };
      };
    };
  };
}

interface ZkBundle {
  fixtures: { original: { sha256Png: string; sha256Rgb: string }; retouched: { sha256Png: string } };
  valid: { origCommitmentHex: string; previewCommitmentHex: string; proof: Groth16ProofHex };
  negativeCases: {
    retouchedOrigCommitment: {
      origCommitmentHex: string;
      previewCommitmentHex: string;
      proof: Groth16ProofHex;
    };
    upscaledThumbnail: {
      origCommitmentHex: string;
      previewCommitmentHex: string;
      proof: Groth16ProofHex;
    };
  };
}

let passed = 0;

async function check(name: string, fn: () => Promise<void>): Promise<void> {
  await fn();
  passed++;
  console.log(`  [PASS ${passed}] ${name}`);
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

async function verifyHorizonTx(
  horizonUrl: string,
  tx: { hash: string; ledger: number; status: 'SUCCESS' | 'FAILED' },
  label: string,
): Promise<void> {
  const res = await fetch(`${horizonUrl}/transactions/${tx.hash}`);
  assert(res.ok, `[${label}] Horizon HTTP ${res.status} for ${tx.hash}`);
  const data = (await res.json()) as { successful: boolean; ledger: number };
  assert(
    data.successful === (tx.status === 'SUCCESS'),
    `[${label}] Expected successful=${tx.status === 'SUCCESS'}, got ${data.successful}`,
  );
  assert(data.ledger === tx.ledger, `[${label}] Expected ledger ${tx.ledger}, got ${data.ledger}`);
}

async function expectSimErr(
  rpcServer: rpc.Server,
  source: string,
  op: ReturnType<typeof buildPayAndGrantOp>,
  expectedCode: number,
  passphrase: string,
  label: string,
): Promise<void> {
  const sim = await simulateOperation(rpcServer, source, op, passphrase);
  assert(rpc.Api.isSimulationError(sim), `[${label}] Expected simulation error #${expectedCode}`);
  const code = extractContractErrorCode(sim.error);
  assert(code === expectedCode, `[${label}] Expected Error(Contract, #${expectedCode}), got ${sim.error}`);
}

async function queryIsEntitled(
  rpcServer: rpc.Server,
  source: string,
  contractId: string,
  dealIdHex: string,
  requester: string,
  passphrase: string,
): Promise<boolean> {
  const sim = await simulateOperation(
    rpcServer,
    source,
    new Contract(contractId).call(
      'is_entitled',
      scBytesHex(dealIdHex),
      Address.fromString(requester).toScVal(),
    ),
    passphrase,
  );
  assert(rpc.Api.isSimulationSuccess(sim) && sim.result?.retval, 'is_entitled simulation failed');
  return Boolean(scValToNative(sim.result.retval));
}

async function runLocalCryptoRoundtrip(originalPng: Uint8Array, receipt: Receipt): Promise<void> {
  const seller = Keypair.random();
  const buyer = Keypair.random();
  const wrongBuyer = Keypair.random();
  const custodianKp = Keypair.random();
  const buyerKem = generateKemKeypair();
  const custodianKem = generateKemKeypair();

  const deals = new Map<string, OnChainDealSnapshot>();
  const entitlements = new Map<string, OnChainEntitlementSnapshot>();
  const txs = new Map<string, TxFinalityResult>();
  const mockChain: ChainFinalityReader = {
    async getDeal(_c, id) {
      return deals.get(id) ?? null;
    },
    async getEntitlement(_c, id) {
      return entitlements.get(id) ?? null;
    },
    async getTransactionFinality(hash) {
      return txs.get(hash) ?? { status: 'NOT_FOUND' };
    },
  };
  const custodian = new KeyCustodian(custodianKp.publicKey(), custodianKem, mockChain);
  const dealIdHex = bytesToHex(new Uint8Array(randomBytes(32)));
  const binding: DealBinding = {
    networkPassphrase: receipt.network.passphrase,
    contractId: receipt.contract.contractId,
    dealIdHex,
    sellerPublicKey: seller.publicKey(),
    buyerPublicKey: buyer.publicKey(),
    custodianPublicKey: custodianKp.publicKey(),
    buyerKemPkSha256Hex: buyerKem.publicKeySha256Hex,
    zkVerifierContractId: receipt.contract.zkVerifierContractId,
    origCommitmentHex: receipt.boundArtifacts.zkOrigCommitmentHex,
    previewCommitmentHex: receipt.boundArtifacts.zkPreviewCommitmentHex,
    pngSha256Hex: receipt.boundArtifacts.originalPngSha256Hex,
  };

  const enc = encryptContent(originalPng, binding);
  assertNoKeyMaterialInBytes(enc.containerBytes, [enc.cek], 'local ciphertext');

  deals.set(dealIdHex, {
    dealIdHex,
    seller: binding.sellerPublicKey,
    buyer: binding.buyerPublicKey,
    custodian: binding.custodianPublicKey,
    token: receipt.contract.tokenContractId,
    amountStroops: 250_000_000n,
    zkVerifier: binding.zkVerifierContractId,
    origCommitmentHex: binding.origCommitmentHex,
    previewCommitmentHex: binding.previewCommitmentHex,
    pngSha256Hex: binding.pngSha256Hex,
    ciphertextSha256Hex: enc.ciphertextSha256Hex,
    buyerKemPkSha256Hex: binding.buyerKemPkSha256Hex,
    zkVerified: true,
    expiryLedger: 9_000_000,
    status: DELIVERY_STATUS.OfferOpen,
    envelopeCommitmentHex: null,
    attestedLedger: null,
    paidLedger: null,
    entitled: false,
  });

  const att = await custodian.verifyAndAcceptCustody({
    binding,
    token: receipt.contract.tokenContractId,
    amountStroops: 250_000_000n,
    containerBytes: enc.containerBytes,
    ciphertextSha256Hex: enc.ciphertextSha256Hex,
    buyerKemPublicKey: buyerKem.publicKey,
    sealedCekForCustodian: sealForCustodian(enc.cek, custodianKem.publicKey, binding, enc.ciphertextSha256Hex),
    expectedRgbSha256Hex: receipt.boundArtifacts.originalRgbSha256Hex,
  });

  deals.set(dealIdHex, {
    ...deals.get(dealIdHex)!,
    status: DELIVERY_STATUS.CustodyAttested,
    envelopeCommitmentHex: att.envelopeCommitmentHex,
    attestedLedger: 100,
  });

  // Before finality -> refused
  let refusedBefore = false;
  try {
    await custodian.withdrawKeyEnvelope(
      signWithdrawalRequest(buyer, {
        networkPassphrase: binding.networkPassphrase,
        contractId: binding.contractId,
        dealIdHex,
        paymentTxHash: '01'.repeat(32),
        nonceHex: bytesToHex(new Uint8Array(randomBytes(16))),
      }),
    );
  } catch (e) {
    refusedBefore = e instanceof CustodianError && e.code === 'TX_NOT_CONFIRMED';
  }
  assert(refusedBefore, 'Local custodian did not refuse before finality');

  // Finalize and recover after restart
  const txHash = '05'.repeat(32);
  txs.set(txHash, { status: 'SUCCESS', ledger: 105 });
  deals.set(dealIdHex, {
    ...deals.get(dealIdHex)!,
    status: DELIVERY_STATUS.PaidAndEntitled,
    paidLedger: 105,
    entitled: true,
  });
  entitlements.set(dealIdHex, {
    recipient: buyer.publicKey(),
    buyerKemPkSha256Hex: buyerKem.publicKeySha256Hex,
    ciphertextSha256Hex: enc.ciphertextSha256Hex,
    envelopeCommitmentHex: att.envelopeCommitmentHex,
    grantedLedger: 105,
  });

  // Wrong buyer refused
  let wrongRefused = false;
  try {
    await custodian.withdrawKeyEnvelope(
      signWithdrawalRequest(wrongBuyer, {
        networkPassphrase: binding.networkPassphrase,
        contractId: binding.contractId,
        dealIdHex,
        paymentTxHash: txHash,
        nonceHex: bytesToHex(new Uint8Array(randomBytes(16))),
      }),
    );
  } catch (e) {
    wrongRefused = e instanceof CustodianError && e.code === 'WRONG_BUYER';
  }
  assert(wrongRefused, 'Local custodian did not refuse wrong buyer');

  const restarted = KeyCustodian.fromVaultSnapshot(
    custodianKp.publicKey(),
    custodianKem,
    mockChain,
    custodian.exportVaultSnapshot(),
  );
  const delivered = await restarted.withdrawKeyEnvelope(
    signWithdrawalRequest(buyer, {
      networkPassphrase: binding.networkPassphrase,
      contractId: binding.contractId,
      dealIdHex,
      paymentTxHash: txHash,
      nonceHex: bytesToHex(new Uint8Array(randomBytes(16))),
    }),
  );
  assert(
    verifyEnvelopeCommitment(delivered.keyEnvelope, delivered.envelopeSaltHex, dealIdHex, att.envelopeCommitmentHex),
    'Envelope commitment verification failed',
  );
  const cek = openKeyEnvelope(delivered.keyEnvelope, buyerKem.secretKey, binding, enc.ciphertextSha256Hex);
  const decrypted = decryptContent(enc.containerBytes, cek, binding);
  assert(Buffer.compare(Buffer.from(decrypted), Buffer.from(originalPng)) === 0, 'Decrypted PNG mismatch');
}

async function main(): Promise<void> {
  console.log('=== BellRelease Delivery · Keyless Independent Testnet Verification ===');

  const receipt = JSON.parse(await readFile(resolve(DELIVERY_ROOT, 'receipt.json'), 'utf8')) as Receipt;
  const zkBundle = JSON.parse(
    await readFile(resolve(REPO_ROOT, 'zk/soroban_proof_bundle.json'), 'utf8'),
  ) as ZkBundle;
  const zkDeployment = JSON.parse(
    await readFile(resolve(REPO_ROOT, 'zk/testnet_deployment.json'), 'utf8'),
  ) as { contract: { contractId: string } };
  const originalPng = new Uint8Array(
    await readFile(resolve(REPO_ROOT, receipt.boundArtifacts.originalPngFile)),
  );
  const ciphertextBytes = new Uint8Array(
    await readFile(resolve(REPO_ROOT, receipt.boundArtifacts.encryptedCiphertextFile)),
  );

  const rpcServer = new rpc.Server(receipt.network.rpcUrl);
  const readSource = receipt.disposableTestnetAccounts.buyerPublicKey;
  const reader = new SorobanRpcFinalityReader(rpcServer, readSource, receipt.network.passphrase);

  await check('Zero secret leaks in legacy/delivery/receipt.json', async () => {
    assertNoSecretLeaks(receipt, 'legacy/delivery/receipt.json');
  });

  await check('Local PNG, ciphertext, and ZK commitment hashes match receipt.json and zk/', async () => {
    assert(
      bytesToHex(sha256(originalPng)) === receipt.boundArtifacts.originalPngSha256Hex,
      'Original PNG SHA-256 mismatch',
    );
    assert(
      receipt.boundArtifacts.originalPngSha256Hex === zkBundle.fixtures.original.sha256Png,
      'PNG SHA-256 mismatch with zk/soroban_proof_bundle.json',
    );
    assert(
      bytesToHex(sha256(ciphertextBytes)) === receipt.boundArtifacts.deal1CiphertextSha256Hex,
      'Encrypted ciphertext SHA-256 mismatch',
    );
    assert(
      receipt.boundArtifacts.zkOrigCommitmentHex === zkBundle.valid.origCommitmentHex &&
        receipt.boundArtifacts.zkPreviewCommitmentHex === zkBundle.valid.previewCommitmentHex,
      'ZK commitments mismatch with zk/soroban_proof_bundle.json',
    );
    assert(
      receipt.contract.zkVerifierContractId === zkDeployment.contract.contractId,
      'ZK verifier contract ID mismatch with zk/testnet_deployment.json',
    );
  });

  await check('All 14 recorded testnet transactions (12 SUCCESS + 2 FAILED) verified on Horizon', async () => {
    const txs: Array<[string, { hash: string; ledger: number; status: 'SUCCESS' | 'FAILED' }]> = [
      ['uploadContractWasm', receipt.contract.transactions.uploadContractWasm!],
      ['createCustomContract', receipt.contract.transactions.createCustomContract!],
      ['extendFootprintTtl', receipt.contract.transactions.extendFootprintTtl!],
      ['deal1.createDeal', receipt.deals.nominalPaidDeal.transactions.createDeal],
      ['deal1.attestCustody', receipt.deals.nominalPaidDeal.transactions.attestCustody],
      ['deal1.wrongBuyerFailedAttempt', receipt.deals.nominalPaidDeal.transactions.wrongBuyerFailedAttempt],
      ['deal1.payAndGrantKeyRight', receipt.deals.nominalPaidDeal.transactions.payAndGrantKeyRight],
      ['deal2.createDeal', receipt.deals.failedPaymentDeal.transactions.createDeal],
      ['deal2.attestCustody', receipt.deals.failedPaymentDeal.transactions.attestCustody],
      ['deal2.drainBuyerBalance', receipt.deals.failedPaymentDeal.transactions.drainBuyerBalance],
      ['deal2.failedPayInsufficientBalance', receipt.deals.failedPaymentDeal.transactions.failedPayInsufficientBalance],
      ['deal3.createDeal', receipt.deals.cancelledDeal.transactions.createDeal],
      ['deal3.attestCustody', receipt.deals.cancelledDeal.transactions.attestCustody],
      ['deal3.cancelDeal', receipt.deals.cancelledDeal.transactions.cancelDeal],
    ];
    await Promise.all(txs.map(([label, tx]) => verifyHorizonTx(receipt.network.horizonUrl, tx, label)));
  });

  await check('Live RPC: Deal 1 is PaidAndEntitled, ZK-verified, bound to hashes, buyer entitled & wrongBuyer NOT entitled', async () => {
    const d1 = receipt.deals.nominalPaidDeal;
    const onChain = await reader.getDeal(receipt.contract.contractId, d1.dealIdHex);
    assert(onChain, 'Deal 1 missing on-chain');
    assert(onChain.status === DELIVERY_STATUS.PaidAndEntitled, `Unexpected status ${onChain.status}`);
    assert(onChain.zkVerified, 'Deal 1 zk_verified must be true');
    assert(onChain.entitled, 'Deal 1 entitled must be true');
    assert(
      onChain.paidLedger === d1.transactions.payAndGrantKeyRight.ledger,
      'Deal 1 paidLedger mismatch',
    );
    assert(onChain.origCommitmentHex === receipt.boundArtifacts.zkOrigCommitmentHex, 'orig_commitment mismatch');
    assert(
      onChain.previewCommitmentHex === receipt.boundArtifacts.zkPreviewCommitmentHex,
      'preview_commitment mismatch',
    );
    assert(onChain.pngSha256Hex === receipt.boundArtifacts.originalPngSha256Hex, 'png_sha256 mismatch');
    assert(onChain.ciphertextSha256Hex === d1.ciphertextSha256Hex, 'ciphertext_sha256 mismatch');
    assert(onChain.envelopeCommitmentHex === d1.envelopeCommitmentHex, 'envelope_commitment mismatch');

    const ent = await reader.getEntitlement(receipt.contract.contractId, d1.dealIdHex);
    assert(ent && ent.recipient === d1.buyerPublicKey, 'Deal 1 entitlement mismatch');
    assert(
      await queryIsEntitled(
        rpcServer,
        readSource,
        receipt.contract.contractId,
        d1.dealIdHex,
        d1.buyerPublicKey,
        receipt.network.passphrase,
      ),
      'is_entitled(buyer) must be true',
    );
    assert(
      !(await queryIsEntitled(
        rpcServer,
        readSource,
        receipt.contract.contractId,
        d1.dealIdHex,
        receipt.disposableTestnetAccounts.wrongBuyerPublicKey,
        receipt.network.passphrase,
      )),
      'is_entitled(wrongBuyer) must be false',
    );
  });

  await check('Live RPC: Deal 2 rolled back atomically after failed payment (CustodyAttested, NOT entitled)', async () => {
    const d2 = receipt.deals.failedPaymentDeal;
    const onChain = await reader.getDeal(receipt.contract.contractId, d2.dealIdHex);
    assert(onChain, 'Deal 2 missing on-chain');
    assert(onChain.status === DELIVERY_STATUS.CustodyAttested, `Expected CustodyAttested, got ${onChain.status}`);
    assert(!onChain.entitled && onChain.paidLedger === null, 'Deal 2 must not be entitled');
    assert(
      !(await queryIsEntitled(
        rpcServer,
        readSource,
        receipt.contract.contractId,
        d2.dealIdHex,
        d2.buyerPublicKey,
        receipt.network.passphrase,
      )),
      'brokeBuyer must NOT be entitled after failed payment',
    );
  });

  await check('Live RPC: Deal 3 is Cancelled and NOT entitled', async () => {
    const d3 = receipt.deals.cancelledDeal;
    const onChain = await reader.getDeal(receipt.contract.contractId, d3.dealIdHex);
    assert(onChain && onChain.status === DELIVERY_STATUS.Cancelled, 'Deal 3 must be Cancelled');
    assert(!onChain.entitled, 'Deal 3 must not be entitled');
  });

  await check('Live RPC simulations: replay payment (#6) and post-payment cancel (#6 irrevocability) rejected on Deal 1', async () => {
    const d1 = receipt.deals.nominalPaidDeal;
    await expectSimErr(
      rpcServer,
      d1.buyerPublicKey,
      buildPayAndGrantOp(receipt.contract.contractId, {
        dealIdHex: d1.dealIdHex,
        payer: d1.buyerPublicKey,
        expectedCiphertextSha256Hex: d1.ciphertextSha256Hex,
        expectedEnvelopeCommitmentHex: d1.envelopeCommitmentHex,
      }),
      6,
      receipt.network.passphrase,
      'replay payment',
    );
    await expectSimErr(
      rpcServer,
      receipt.disposableTestnetAccounts.sellerPublicKey,
      buildCancelDealOp(
        receipt.contract.contractId,
        d1.dealIdHex,
        receipt.disposableTestnetAccounts.sellerPublicKey,
      ),
      6,
      receipt.network.passphrase,
      'post-payment cancel',
    );
  });

  await check('Live RPC simulations: wrong buyer (#8), ciphertext substitution (#11), envelope substitution (#12) rejected on Deal 2', async () => {
    const d2 = receipt.deals.failedPaymentDeal;
    await expectSimErr(
      rpcServer,
      receipt.disposableTestnetAccounts.wrongBuyerPublicKey,
      buildPayAndGrantOp(receipt.contract.contractId, {
        dealIdHex: d2.dealIdHex,
        payer: receipt.disposableTestnetAccounts.wrongBuyerPublicKey,
        expectedCiphertextSha256Hex: d2.ciphertextSha256Hex,
        expectedEnvelopeCommitmentHex: d2.envelopeCommitmentHex,
      }),
      8,
      receipt.network.passphrase,
      'wrong buyer',
    );
    await expectSimErr(
      rpcServer,
      d2.buyerPublicKey,
      buildPayAndGrantOp(receipt.contract.contractId, {
        dealIdHex: d2.dealIdHex,
        payer: d2.buyerPublicKey,
        expectedCiphertextSha256Hex: 'ff'.repeat(32),
        expectedEnvelopeCommitmentHex: d2.envelopeCommitmentHex,
      }),
      11,
      receipt.network.passphrase,
      'ciphertext substitution',
    );
    await expectSimErr(
      rpcServer,
      d2.buyerPublicKey,
      buildPayAndGrantOp(receipt.contract.contractId, {
        dealIdHex: d2.dealIdHex,
        payer: d2.buyerPublicKey,
        expectedCiphertextSha256Hex: d2.ciphertextSha256Hex,
        expectedEnvelopeCommitmentHex: 'ee'.repeat(32),
      }),
      12,
      receipt.network.passphrase,
      'envelope commitment substitution',
    );
  });

  await check('Live RPC simulations: cross-contract ZK substitutions (retouched & upscaled -> #10) and pay-after-cancel (#6) rejected', async () => {
    const dummyId = bytesToHex(new Uint8Array(randomBytes(32)));
    const latest = (await rpcServer.getLatestLedger()).sequence;
    for (const [label, neg] of [
      ['ZK retouched', zkBundle.negativeCases.retouchedOrigCommitment],
      ['ZK upscaled', zkBundle.negativeCases.upscaledThumbnail],
    ] as const) {
      await expectSimErr(
        rpcServer,
        receipt.disposableTestnetAccounts.sellerPublicKey,
        buildCreateDealOp(receipt.contract.contractId, {
          dealIdHex: dummyId,
          seller: receipt.disposableTestnetAccounts.sellerPublicKey,
          buyer: receipt.disposableTestnetAccounts.buyerPublicKey,
          custodian: receipt.disposableTestnetAccounts.custodianPublicKey,
          token: receipt.contract.tokenContractId,
          amountStroops: 100_000_000n,
          zkVerifier: receipt.contract.zkVerifierContractId,
          zkProof: neg.proof,
          origCommitmentHex: neg.origCommitmentHex,
          previewCommitmentHex: neg.previewCommitmentHex,
          pngSha256Hex: receipt.boundArtifacts.originalPngSha256Hex,
          ciphertextSha256Hex: receipt.boundArtifacts.deal1CiphertextSha256Hex,
          buyerKemPkSha256Hex: receipt.disposableTestnetAccounts.buyerKemPkSha256Hex,
          expiryLedger: latest + 1000,
        }),
        10,
        receipt.network.passphrase,
        label,
      );
    }

    const d3 = receipt.deals.cancelledDeal;
    await expectSimErr(
      rpcServer,
      d3.buyerPublicKey,
      buildPayAndGrantOp(receipt.contract.contractId, {
        dealIdHex: d3.dealIdHex,
        payer: d3.buyerPublicKey,
        expectedCiphertextSha256Hex: d3.ciphertextSha256Hex,
        expectedEnvelopeCommitmentHex: d3.envelopeCommitmentHex,
      }),
      6,
      receipt.network.passphrase,
      'pay on cancelled deal',
    );
  });

  await check('Local keyless crypto + custodian finality gating + crash recovery roundtrip matches amara-original.png', async () => {
    await runLocalCryptoRoundtrip(originalPng, receipt);
  });

  console.log(`\n=== ALL ${passed}/${passed} KEYLESS VERIFICATION CHECKS PASSED ===`);
}

main().catch((err) => {
  console.error('verify-delivery failed:', err);
  process.exitCode = 1;
});
