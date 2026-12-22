import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  Address,
  Asset,
  Contract,
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  type Transaction,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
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
  CustodianError,
  DELIVERY_STATUS,
  KeyCustodian,
} from '../src/custodian.js';
import {
  BASE_FEE,
  DEFAULT_HORIZON_URL,
  DEFAULT_NETWORK_PASSPHRASE,
  DEFAULT_RPC_URL,
  type Groth16ProofHex,
  SorobanRpcFinalityReader,
  buildAttestCustodyOp,
  buildCancelDealOp,
  buildCreateDealOp,
  buildPayAndGrantOp,
  extractContractErrorCode,
  simulateOperation,
} from '../src/soroban.js';

const DELIVERY_ROOT = resolve(import.meta.dirname, '..');
const REPO_ROOT = resolve(DELIVERY_ROOT, '..', '..');
const FRIENDBOT_URL = 'https://friendbot.stellar.org';

const EXPIRY_OFFSET_LEDGERS = 600_000; // ~34.7 days at 5 s/ledger (< MAX_EXPIRY_LEDGERS = 650_000)
const CONTRACT_TTL_CANDIDATES = [1_000_000, 500_000];
const DEAL1_AMOUNT_STROOPS = 250_000_000n; // 25 XLM
const DEAL2_AMOUNT_STROOPS = 5_000_000_000n; // 500 XLM (exceeds drained brokeBuyer balance)
const DEAL3_AMOUNT_STROOPS = 100_000_000n; // 10 XLM (cancelled before payment)

interface ZkProofBundle {
  fixtures: {
    original: { sha256Png: string; sha256Rgb: string; pngBytes: number };
    retouched: { sha256Png: string; sha256Rgb: string };
  };
  vk: { vkSha256Hex: string };
  valid: {
    origCommitmentHex: string;
    previewCommitmentHex: string;
    proof: Groth16ProofHex;
  };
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
    tamperedProofNegA: {
      origCommitmentHex: string;
      previewCommitmentHex: string;
      proof: Groth16ProofHex;
    };
  };
}

interface ZkDeployment {
  contract: { contractId: string; vkSha256Hex: string };
}

interface TxRecord {
  status: 'SUCCESS' | 'FAILED';
  hash: string;
  ledger: number;
  feeChargedStroops: number;
  feeChargedXlm: string;
  horizonUrl: string;
  durationMs: number;
  simulationInstructions: number | null;
  simulationMinResourceFeeStroops: number | null;
  returnValue?: unknown;
}

const forbiddenSecretBuffers: Uint8Array[] = [];
const allTxXdrs: Array<{ label: string; xdr: string }> = [];

function trackSecret(buf: Uint8Array): void {
  forbiddenSecretBuffers.push(new Uint8Array(buf));
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

async function fundWithFriendbot(publicKey: string): Promise<void> {
  const res = await fetch(`${FRIENDBOT_URL}?addr=${encodeURIComponent(publicKey)}`);
  if (!res.ok) {
    throw new Error(`Friendbot failed for ${publicKey} (${res.status}): ${await res.text()}`);
  }
}

async function fetchXlmBalanceStroops(publicKey: string): Promise<bigint> {
  const res = await fetch(`${DEFAULT_HORIZON_URL}/accounts/${publicKey}`);
  if (!res.ok) throw new Error(`Horizon account lookup failed for ${publicKey}: ${res.status}`);
  const data = (await res.json()) as { balances: Array<{ asset_type: string; balance: string }> };
  const native = data.balances.find((b) => b.asset_type === 'native');
  if (!native) throw new Error(`No native balance for ${publicKey}`);
  const [whole, frac = ''] = native.balance.split('.');
  return BigInt(whole!) * 10_000_000n + BigInt(frac.padEnd(7, '0').slice(0, 7));
}

async function fetchHorizonTxFee(txHash: string): Promise<{ feeCharged: number; successful: boolean }> {
  for (let i = 0; i < 15; i++) {
    const res = await fetch(`${DEFAULT_HORIZON_URL}/transactions/${txHash}`);
    if (res.ok) {
      const data = (await res.json()) as { fee_charged: string; successful: boolean };
      return { feeCharged: Number.parseInt(data.fee_charged, 10), successful: Boolean(data.successful) };
    }
    await sleep(1000);
  }
  throw new Error(`Horizon did not index transaction ${txHash} in time`);
}

function formatStroopsAsXlm(stroops: number | bigint): string {
  const neg = BigInt(stroops) < 0n;
  const abs = neg ? -BigInt(stroops) : BigInt(stroops);
  const whole = abs / 10_000_000n;
  const frac = (abs % 10_000_000n).toString().padStart(7, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

async function sendAndAwaitTx(
  rpcServer: rpc.Server,
  signer: Keypair,
  tx: Transaction,
  label: string,
  expectedStatus: 'SUCCESS' | 'FAILED',
  simMeta?: { instructions: number | null; minResourceFee: number | null },
): Promise<{ record: TxRecord; rawReturnValue: xdr.ScVal | undefined }> {
  const t0 = performance.now();
  tx.sign(signer);
  const txXdr = tx.toXDR();
  allTxXdrs.push({ label, xdr: txXdr });
  assertNoKeyMaterialInBytes(txXdr, forbiddenSecretBuffers, `tx XDR (${label})`);

  const sendResp = await rpcServer.sendTransaction(tx);
  if (sendResp.status === 'ERROR') {
    throw new Error(
      `[${label}] sendTransaction ERROR: ${sendResp.errorResult?.toXDR('base64') ?? JSON.stringify(sendResp)}`,
    );
  }

  for (let attempt = 0; attempt < 60; attempt++) {
    const txResp = await rpcServer.getTransaction(sendResp.hash);
    if (
      txResp.status === rpc.Api.GetTransactionStatus.SUCCESS ||
      txResp.status === rpc.Api.GetTransactionStatus.FAILED
    ) {
      const actualStatus =
        txResp.status === rpc.Api.GetTransactionStatus.SUCCESS ? 'SUCCESS' : 'FAILED';
      if (actualStatus !== expectedStatus) {
        throw new Error(`[${label}] Expected ${expectedStatus}, got ${actualStatus} (${sendResp.hash})`);
      }
      const durationMs = Math.round(performance.now() - t0);
      const horizon = await fetchHorizonTxFee(sendResp.hash);
      if (horizon.successful !== (expectedStatus === 'SUCCESS')) {
        throw new Error(`[${label}] Horizon successful=${horizon.successful} mismatch`);
      }
      return {
        record: {
          status: actualStatus,
          hash: sendResp.hash,
          ledger: txResp.ledger,
          feeChargedStroops: horizon.feeCharged,
          feeChargedXlm: formatStroopsAsXlm(horizon.feeCharged),
          horizonUrl: `${DEFAULT_HORIZON_URL}/transactions/${sendResp.hash}`,
          durationMs,
          simulationInstructions: simMeta?.instructions ?? null,
          simulationMinResourceFeeStroops: simMeta?.minResourceFee ?? null,
        },
        rawReturnValue:
          txResp.status === rpc.Api.GetTransactionStatus.SUCCESS ? txResp.returnValue : undefined,
      };
    }
    await sleep(1500);
  }
  throw new Error(`[${label}] Timed out waiting for ${sendResp.hash}`);
}

function extractSimMeta(sim: rpc.Api.SimulateTransactionSuccessResponse): {
  instructions: number | null;
  minResourceFee: number | null;
} {
  const txData = sim.transactionData?.build();
  const instructions = txData ? Number(txData.resources.instructions) : null;
  const minResourceFee = sim.minResourceFee ? Number.parseInt(sim.minResourceFee, 10) : null;
  return { instructions, minResourceFee };
}

async function submitSorobanOp(
  rpcServer: rpc.Server,
  signer: Keypair,
  operation: xdr.Operation,
  label: string,
): Promise<{ record: TxRecord; rawReturnValue: xdr.ScVal | undefined }> {
  const sourceAccount = await rpcServer.getAccount(signer.publicKey());
  const raw = new TransactionBuilder(sourceAccount, {
    fee: BASE_FEE,
    networkPassphrase: DEFAULT_NETWORK_PASSPHRASE,
  })
    .addOperation(operation)
    .setTimeout(60)
    .build();

  const sim = await rpcServer.simulateTransaction(raw);
  if (!rpc.Api.isSimulationSuccess(sim)) {
    throw new Error(`[${label}] Simulation failed: ${rpc.Api.isSimulationError(sim) ? sim.error : 'unknown'}`);
  }
  const assembled = rpc.assembleTransaction(raw, sim).build();
  return sendAndAwaitTx(rpcServer, signer, assembled, label, 'SUCCESS', extractSimMeta(sim));
}

async function extendContractTtl(
  rpcServer: rpc.Server,
  signer: Keypair,
  contractId: string,
  wasmHash: Buffer,
  ledgers: number,
): Promise<TxRecord> {
  const sourceAccount = await rpcServer.getAccount(signer.publicKey());
  const codeKey = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: wasmHash }));
  const raw = new TransactionBuilder(sourceAccount, {
    fee: BASE_FEE,
    networkPassphrase: DEFAULT_NETWORK_PASSPHRASE,
  })
    .addOperation(Operation.extendFootprintTtl({ extendTo: ledgers }))
    .setSorobanData(
      new SorobanDataBuilder()
        .setReadOnly([new Contract(contractId).getFootprint(), codeKey])
        .build(),
    )
    .setTimeout(60)
    .build();
  const prepared = await rpcServer.prepareTransaction(raw);
  const { record } = await sendAndAwaitTx(rpcServer, signer, prepared, 'extendFootprintTtl', 'SUCCESS');
  return record;
}

async function expectSimContractError(
  rpcServer: rpc.Server,
  sourcePublicKey: string,
  operation: xdr.Operation,
  expectedCode: number,
  label: string,
): Promise<{ error: string; contractErrorCode: number }> {
  const sim = await simulateOperation(rpcServer, sourcePublicKey, operation);
  if (!rpc.Api.isSimulationError(sim)) {
    throw new Error(`[${label}] Expected simulation error #${expectedCode}, but simulation succeeded`);
  }
  const code = extractContractErrorCode(sim.error);
  if (code !== expectedCode) {
    throw new Error(`[${label}] Expected contract error #${expectedCode}, got: ${sim.error}`);
  }
  return { error: sim.error, contractErrorCode: code };
}

async function expectCustodianError(
  fn: () => Promise<unknown>,
  expectedCode: string,
  label: string,
): Promise<{ code: string; message: string }> {
  try {
    await fn();
  } catch (err) {
    if (err instanceof CustodianError && err.code === expectedCode) {
      return { code: err.code, message: err.message };
    }
    throw new Error(
      `[${label}] Expected CustodianError(${expectedCode}), got: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  throw new Error(`[${label}] Expected CustodianError(${expectedCode}), but succeeded`);
}

async function main(): Promise<void> {
  if (DEFAULT_NETWORK_PASSPHRASE !== Networks.TESTNET) {
    throw new Error('Refusing to run outside Stellar Testnet');
  }
  console.log('=== BellRelease Delivery · Stellar Testnet Deployment & Full E2E Proof ===');

  const rpcServer = new rpc.Server(DEFAULT_RPC_URL);
  const tokenContractId = Asset.native().contractId(DEFAULT_NETWORK_PASSPHRASE);

  // Load existing repo artifacts (read-only)
  const originalPng = new Uint8Array(
    await readFile(resolve(REPO_ROOT, 'fixtures/amara-original.png')),
  );
  const retouchedPng = new Uint8Array(
    await readFile(resolve(REPO_ROOT, 'fixtures/amara-retouched.png')),
  );
  const zkBundle = JSON.parse(
    await readFile(resolve(REPO_ROOT, 'zk/soroban_proof_bundle.json'), 'utf8'),
  ) as ZkProofBundle;
  const zkDeployment = JSON.parse(
    await readFile(resolve(REPO_ROOT, 'zk/testnet_deployment.json'), 'utf8'),
  ) as ZkDeployment;
  const wasmBytes = new Uint8Array(
    await readFile(
      resolve(DELIVERY_ROOT, 'target/wasm32v1-none/release/bellrelease_delivery.wasm'),
    ),
  );
  const wasmSha256Hex = bytesToHex(sha256(wasmBytes));
  const originalPngSha256Hex = bytesToHex(sha256(originalPng));
  if (originalPngSha256Hex !== zkBundle.fixtures.original.sha256Png) {
    throw new Error('Fixture PNG SHA-256 mismatch against zk/soroban_proof_bundle.json');
  }

  // 1. Create disposable in-memory accounts and fund via Friendbot (never logged or saved)
  const seller = Keypair.random();
  const buyer = Keypair.random();
  const custodianKp = Keypair.random();
  const wrongBuyer = Keypair.random();
  const brokeBuyer = Keypair.random();
  const buyerKem = generateKemKeypair();
  const brokeBuyerKem = generateKemKeypair();
  const custodianKem = generateKemKeypair();

  trackSecret(buyerKem.secretKey);
  trackSecret(brokeBuyerKem.secretKey);
  trackSecret(custodianKem.secretKey);

  console.log('[1/11] Funding 5 disposable in-memory testnet accounts via Friendbot...');
  await Promise.all([
    fundWithFriendbot(seller.publicKey()),
    fundWithFriendbot(buyer.publicKey()),
    fundWithFriendbot(custodianKp.publicKey()),
    fundWithFriendbot(wrongBuyer.publicKey()),
    fundWithFriendbot(brokeBuyer.publicKey()),
  ]);

  // 2. Upload and deploy dedicated BellReleaseDelivery contract + extend TTL
  console.log(`[2/11] Uploading bellrelease_delivery.wasm (${wasmBytes.length} B) and deploying...`);
  const uploadRes = await submitSorobanOp(
    rpcServer,
    seller,
    Operation.uploadContractWasm({ wasm: Buffer.from(wasmBytes) }),
    'uploadContractWasm',
  );
  const uploadedWasmHash = uploadRes.rawReturnValue
    ? scValToNative(uploadRes.rawReturnValue)
    : undefined;
  if (!(uploadedWasmHash instanceof Uint8Array)) {
    throw new Error('uploadContractWasm did not return wasm hash');
  }
  const deployRes = await submitSorobanOp(
    rpcServer,
    seller,
    Operation.createCustomContract({
      address: Address.fromString(seller.publicKey()),
      wasmHash: Buffer.from(uploadedWasmHash),
      salt: randomBytes(32),
    }),
    'createCustomContract',
  );
  const contractId = deployRes.rawReturnValue ? String(scValToNative(deployRes.rawReturnValue)) : '';
  if (!contractId.startsWith('C')) {
    throw new Error(`Invalid deployed contractId: ${contractId}`);
  }
  console.log(`       Deployed BellReleaseDelivery contract: ${contractId}`);

  let ttlRecord: TxRecord | null = null;
  let ttlExtendedTo = 0;
  for (const ledgers of CONTRACT_TTL_CANDIDATES) {
    try {
      ttlRecord = await extendContractTtl(
        rpcServer,
        seller,
        contractId,
        Buffer.from(uploadedWasmHash),
        ledgers,
      );
      ttlExtendedTo = ledgers;
      break;
    } catch {
      // Try next candidate
    }
  }
  if (!ttlRecord) throw new Error('Failed to extend contract TTL');
  console.log(`       TTL extended to ${ttlExtendedTo} ledgers (${ttlRecord.hash})`);

  const latestLedger = (await rpcServer.getLatestLedger()).sequence;
  const expiryLedger = latestLedger + EXPIRY_OFFSET_LEDGERS;

  const finalityReader = new SorobanRpcFinalityReader(rpcServer, custodianKp.publicKey());
  const custodian = new KeyCustodian(custodianKp.publicKey(), custodianKem, finalityReader);

  // 3. ZK substitution refusals via cross-contract call to CBJ4QNT5...B7WA
  console.log('[3/11] Checking cross-contract ZK substitution refusals on testnet...');
  const dummyDealId = bytesToHex(new Uint8Array(randomBytes(32)));
  const zkRefusalRetouched = await expectSimContractError(
    rpcServer,
    seller.publicKey(),
    buildCreateDealOp(contractId, {
      dealIdHex: dummyDealId,
      seller: seller.publicKey(),
      buyer: buyer.publicKey(),
      custodian: custodianKp.publicKey(),
      token: tokenContractId,
      amountStroops: DEAL1_AMOUNT_STROOPS,
      zkVerifier: zkDeployment.contract.contractId,
      zkProof: zkBundle.negativeCases.retouchedOrigCommitment.proof,
      origCommitmentHex: zkBundle.negativeCases.retouchedOrigCommitment.origCommitmentHex,
      previewCommitmentHex: zkBundle.negativeCases.retouchedOrigCommitment.previewCommitmentHex,
      pngSha256Hex: zkBundle.fixtures.retouched.sha256Png,
      ciphertextSha256Hex: 'aa'.repeat(32),
      buyerKemPkSha256Hex: buyerKem.publicKeySha256Hex,
      expiryLedger,
    }),
    10,
    'create_deal ZK retouched refusal',
  );
  const zkRefusalUpscaled = await expectSimContractError(
    rpcServer,
    seller.publicKey(),
    buildCreateDealOp(contractId, {
      dealIdHex: dummyDealId,
      seller: seller.publicKey(),
      buyer: buyer.publicKey(),
      custodian: custodianKp.publicKey(),
      token: tokenContractId,
      amountStroops: DEAL1_AMOUNT_STROOPS,
      zkVerifier: zkDeployment.contract.contractId,
      zkProof: zkBundle.negativeCases.upscaledThumbnail.proof,
      origCommitmentHex: zkBundle.negativeCases.upscaledThumbnail.origCommitmentHex,
      previewCommitmentHex: zkBundle.negativeCases.upscaledThumbnail.previewCommitmentHex,
      pngSha256Hex: originalPngSha256Hex,
      ciphertextSha256Hex: 'aa'.repeat(32),
      buyerKemPkSha256Hex: buyerKem.publicKeySha256Hex,
      expiryLedger,
    }),
    10,
    'create_deal ZK upscaled refusal',
  );
  const zkRefusalTamperedProof = await expectSimContractError(
    rpcServer,
    seller.publicKey(),
    buildCreateDealOp(contractId, {
      dealIdHex: dummyDealId,
      seller: seller.publicKey(),
      buyer: buyer.publicKey(),
      custodian: custodianKp.publicKey(),
      token: tokenContractId,
      amountStroops: DEAL1_AMOUNT_STROOPS,
      zkVerifier: zkDeployment.contract.contractId,
      zkProof: zkBundle.negativeCases.tamperedProofNegA.proof,
      origCommitmentHex: zkBundle.negativeCases.tamperedProofNegA.origCommitmentHex,
      previewCommitmentHex: zkBundle.negativeCases.tamperedProofNegA.previewCommitmentHex,
      pngSha256Hex: originalPngSha256Hex,
      ciphertextSha256Hex: 'aa'.repeat(32),
      buyerKemPkSha256Hex: buyerKem.publicKeySha256Hex,
      expiryLedger,
    }),
    10,
    'create_deal ZK tampered proof refusal',
  );

  // 4. Deal 1: Encrypt amara-original.png and create on-chain deal (real cross-contract Groth16 verify)
  console.log('[4/11] Deal 1: Encrypting amara-original.png (AES-256-GCM + AAD) and creating deal...');
  const deal1IdHex = bytesToHex(new Uint8Array(randomBytes(32)));
  const deal1Binding: DealBinding = {
    networkPassphrase: DEFAULT_NETWORK_PASSPHRASE,
    contractId,
    dealIdHex: deal1IdHex,
    sellerPublicKey: seller.publicKey(),
    buyerPublicKey: buyer.publicKey(),
    custodianPublicKey: custodianKp.publicKey(),
    buyerKemPkSha256Hex: buyerKem.publicKeySha256Hex,
    zkVerifierContractId: zkDeployment.contract.contractId,
    origCommitmentHex: zkBundle.valid.origCommitmentHex,
    previewCommitmentHex: zkBundle.valid.previewCommitmentHex,
    pngSha256Hex: originalPngSha256Hex,
  };
  const tEnc0 = performance.now();
  const deal1Encrypted = encryptContent(originalPng, deal1Binding);
  const encryptDurationMs = Number((performance.now() - tEnc0).toFixed(2));
  trackSecret(deal1Encrypted.cek);
  assertNoKeyMaterialInBytes(
    deal1Encrypted.containerBytes,
    [deal1Encrypted.cek],
    'deal1 ciphertext container',
  );

  const deal1Create = await submitSorobanOp(
    rpcServer,
    seller,
    buildCreateDealOp(contractId, {
      dealIdHex: deal1IdHex,
      seller: seller.publicKey(),
      buyer: buyer.publicKey(),
      custodian: custodianKp.publicKey(),
      token: tokenContractId,
      amountStroops: DEAL1_AMOUNT_STROOPS,
      zkVerifier: zkDeployment.contract.contractId,
      zkProof: zkBundle.valid.proof,
      origCommitmentHex: zkBundle.valid.origCommitmentHex,
      previewCommitmentHex: zkBundle.valid.previewCommitmentHex,
      pngSha256Hex: originalPngSha256Hex,
      ciphertextSha256Hex: deal1Encrypted.ciphertextSha256Hex,
      buyerKemPkSha256Hex: buyerKem.publicKeySha256Hex,
      expiryLedger,
    }),
    'deal1 create_deal',
  );
  console.log(`       Deal 1 created & Groth16 verified on-chain: ${deal1Create.record.hash}`);

  // Verify payment before custodian attestation is rejected
  const payBeforeAttestRefusal = await expectSimContractError(
    rpcServer,
    buyer.publicKey(),
    buildPayAndGrantOp(contractId, {
      dealIdHex: deal1IdHex,
      payer: buyer.publicKey(),
      expectedCiphertextSha256Hex: deal1Encrypted.ciphertextSha256Hex,
      expectedEnvelopeCommitmentHex: 'cc'.repeat(32),
    }),
    6,
    'pay before attest',
  );

  // 5. Custodian off-chain verification (rejects tampered ciphertext & retouched PNG, accepts valid)
  console.log('[5/11] Deal 1: Custodian off-chain verification & on-chain attest_custody...');
  const deal1SealedCekForCustodian = sealForCustodian(
    deal1Encrypted.cek,
    custodianKem.publicKey,
    deal1Binding,
    deal1Encrypted.ciphertextSha256Hex,
  );
  const tamperedCiphertext = new Uint8Array(deal1Encrypted.containerBytes);
  tamperedCiphertext[tamperedCiphertext.length - 18]! ^= 0x01;
  const custodianRefusalTamperedCt = await expectCustodianError(
    () =>
      custodian.verifyAndAcceptCustody({
        binding: deal1Binding,
        token: tokenContractId,
        amountStroops: DEAL1_AMOUNT_STROOPS,
        containerBytes: tamperedCiphertext,
        ciphertextSha256Hex: deal1Encrypted.ciphertextSha256Hex,
        buyerKemPublicKey: buyerKem.publicKey,
        sealedCekForCustodian: deal1SealedCekForCustodian,
        expectedRgbSha256Hex: zkBundle.fixtures.original.sha256Rgb,
      }),
    'CIPHERTEXT_HASH_MISMATCH',
    'custodian tampered ciphertext',
  );

  // Also test custodian rejects substituted retouched PNG (ciphertext matching retouched but bound to original pngSha256)
  const retouchedEnc = encryptContent(retouchedPng, deal1Binding);
  trackSecret(retouchedEnc.cek);
  const custodianRefusalRetouched = await expectCustodianError(
    () =>
      custodian.verifyAndAcceptCustody({
        binding: deal1Binding,
        token: tokenContractId,
        amountStroops: DEAL1_AMOUNT_STROOPS,
        containerBytes: retouchedEnc.containerBytes,
        ciphertextSha256Hex: retouchedEnc.ciphertextSha256Hex,
        buyerKemPublicKey: buyerKem.publicKey,
        sealedCekForCustodian: sealForCustodian(
          retouchedEnc.cek,
          custodianKem.publicKey,
          deal1Binding,
          retouchedEnc.ciphertextSha256Hex,
        ),
        expectedRgbSha256Hex: zkBundle.fixtures.original.sha256Rgb,
      }),
    'ON_CHAIN_BINDING_MISMATCH',
    'custodian retouched ciphertext mismatch',
  );

  const deal1Attestation = await custodian.verifyAndAcceptCustody({
    binding: deal1Binding,
    token: tokenContractId,
    amountStroops: DEAL1_AMOUNT_STROOPS,
    containerBytes: deal1Encrypted.containerBytes,
    ciphertextSha256Hex: deal1Encrypted.ciphertextSha256Hex,
    buyerKemPublicKey: buyerKem.publicKey,
    sealedCekForCustodian: deal1SealedCekForCustodian,
    expectedRgbSha256Hex: zkBundle.fixtures.original.sha256Rgb,
  });

  // Track vault envelope salt so we can prove it never enters any tx or public file!
  const deal1VaultRec = custodian
    .exportVaultSnapshot()
    .records.find((r) => r.binding.dealIdHex === deal1IdHex)!;
  trackSecret(Buffer.from(deal1VaultRec.envelopeSaltHex, 'hex'));

  const deal1AttestTx = await submitSorobanOp(
    rpcServer,
    custodianKp,
    buildAttestCustodyOp(contractId, {
      dealIdHex: deal1IdHex,
      custodian: custodianKp.publicKey(),
      expectedPngSha256Hex: originalPngSha256Hex,
      expectedCiphertextSha256Hex: deal1Encrypted.ciphertextSha256Hex,
      envelopeCommitmentHex: deal1Attestation.envelopeCommitmentHex,
    }),
    'deal1 attest_custody',
  );
  console.log(`       Deal 1 custody attested on-chain: ${deal1AttestTx.record.hash}`);

  // 6. Absence of key before payment + Wrong buyer REAL failed tx on testnet + Substitution checks
  console.log('[6/11] Deal 1: Verifying no key before payment & recording REAL failed wrong-buyer tx...');
  const prePaymentKeyRefusal = await expectCustodianError(
    () =>
      custodian.withdrawKeyEnvelope(
        signWithdrawalRequest(buyer, {
          networkPassphrase: DEFAULT_NETWORK_PASSPHRASE,
          contractId,
          dealIdHex: deal1IdHex,
          paymentTxHash: '01'.repeat(32),
          nonceHex: bytesToHex(new Uint8Array(randomBytes(16))),
        }),
      ),
    'TX_NOT_CONFIRMED',
    'withdraw before payment',
  );

  // Confirm wrong buyer simulation fails with #8 UnauthorizedBuyer
  const wrongBuyerOp = buildPayAndGrantOp(contractId, {
    dealIdHex: deal1IdHex,
    payer: wrongBuyer.publicKey(),
    expectedCiphertextSha256Hex: deal1Encrypted.ciphertextSha256Hex,
    expectedEnvelopeCommitmentHex: deal1Attestation.envelopeCommitmentHex,
  });
  const wrongBuyerSimRefusal = await expectSimContractError(
    rpcServer,
    wrongBuyer.publicKey(),
    wrongBuyerOp,
    8,
    'wrong buyer simulation',
  );

  // Record a REAL signed FAILED wrong-buyer transaction on testnet using valid sibling footprint
  const validPaySimForBudget = await simulateOperation(
    rpcServer,
    buyer.publicKey(),
    buildPayAndGrantOp(contractId, {
      dealIdHex: deal1IdHex,
      payer: buyer.publicKey(),
      expectedCiphertextSha256Hex: deal1Encrypted.ciphertextSha256Hex,
      expectedEnvelopeCommitmentHex: deal1Attestation.envelopeCommitmentHex,
    }),
  );
  if (!rpc.Api.isSimulationSuccess(validPaySimForBudget)) {
    throw new Error('Expected valid pay simulation for budget estimation to succeed');
  }
  const wrongBuyerAccount = await rpcServer.getAccount(wrongBuyer.publicKey());
  const wrongBuyerRawTx = new TransactionBuilder(wrongBuyerAccount, {
    fee: String(Number.parseInt(BASE_FEE, 10) + Number.parseInt(validPaySimForBudget.minResourceFee, 10) + 50_000),
    networkPassphrase: DEFAULT_NETWORK_PASSPHRASE,
  })
    .addOperation(wrongBuyerOp)
    .setSorobanData(validPaySimForBudget.transactionData.build())
    .setTimeout(60)
    .build();
  const wrongBuyerFailedTx = await sendAndAwaitTx(
    rpcServer,
    wrongBuyer,
    wrongBuyerRawTx,
    'deal1 wrong_buyer FAILED tx',
    'FAILED',
  );
  console.log(`       Recorded REAL failed wrong-buyer tx: ${wrongBuyerFailedTx.record.hash}`);

  // Substitutions in simulation before payment
  const ctSubSimRefusal = await expectSimContractError(
    rpcServer,
    buyer.publicKey(),
    buildPayAndGrantOp(contractId, {
      dealIdHex: deal1IdHex,
      payer: buyer.publicKey(),
      expectedCiphertextSha256Hex: 'ff'.repeat(32),
      expectedEnvelopeCommitmentHex: deal1Attestation.envelopeCommitmentHex,
    }),
    11,
    'ciphertext substitution simulation',
  );
  const envSubSimRefusal = await expectSimContractError(
    rpcServer,
    buyer.publicKey(),
    buildPayAndGrantOp(contractId, {
      dealIdHex: deal1IdHex,
      payer: buyer.publicKey(),
      expectedCiphertextSha256Hex: deal1Encrypted.ciphertextSha256Hex,
      expectedEnvelopeCommitmentHex: 'ee'.repeat(32),
    }),
    12,
    'envelope commitment substitution simulation',
  );

  // 7. Deal 1: Nominal atomic pay_and_grant_key_right
  console.log('[7/11] Deal 1: Executing atomic pay_and_grant_key_right (25 XLM)...');
  const sellerBalanceBefore = await fetchXlmBalanceStroops(seller.publicKey());
  const buyerBalanceBefore = await fetchXlmBalanceStroops(buyer.publicKey());
  const deal1PayTx = await submitSorobanOp(
    rpcServer,
    buyer,
    buildPayAndGrantOp(contractId, {
      dealIdHex: deal1IdHex,
      payer: buyer.publicKey(),
      expectedCiphertextSha256Hex: deal1Encrypted.ciphertextSha256Hex,
      expectedEnvelopeCommitmentHex: deal1Attestation.envelopeCommitmentHex,
    }),
    'deal1 pay_and_grant_key_right',
  );
  const sellerBalanceAfter = await fetchXlmBalanceStroops(seller.publicKey());
  const buyerBalanceAfter = await fetchXlmBalanceStroops(buyer.publicKey());
  const sellerDeltaStroops = sellerBalanceAfter - sellerBalanceBefore;
  if (sellerDeltaStroops !== DEAL1_AMOUNT_STROOPS) {
    throw new Error(`Expected seller delta ${DEAL1_AMOUNT_STROOPS}, got ${sellerDeltaStroops}`);
  }
  console.log(
    `       Atomic payment + key right finalized at ledger ${deal1PayTx.record.ledger} (+${formatStroopsAsXlm(sellerDeltaStroops)} XLM)`,
  );

  // Verify replay payment & post-payment cancel are refused on-chain
  const replayPayRefusal = await expectSimContractError(
    rpcServer,
    buyer.publicKey(),
    buildPayAndGrantOp(contractId, {
      dealIdHex: deal1IdHex,
      payer: buyer.publicKey(),
      expectedCiphertextSha256Hex: deal1Encrypted.ciphertextSha256Hex,
      expectedEnvelopeCommitmentHex: deal1Attestation.envelopeCommitmentHex,
    }),
    6,
    'replay pay_and_grant_key_right',
  );
  const postPayCancelRefusal = await expectSimContractError(
    rpcServer,
    seller.publicKey(),
    buildCancelDealOp(contractId, deal1IdHex, seller.publicKey()),
    6,
    'cancel after payment (irrevocability)',
  );

  // 8. Post-finality custodian delivery, wrong buyer refusal, replay refusal, and crash recovery
  console.log('[8/11] Deal 1: Post-finality custodian withdrawal, decryption & crash recovery...');
  const wrongBuyerWithdrawRefusal = await expectCustodianError(
    () =>
      custodian.withdrawKeyEnvelope(
        signWithdrawalRequest(wrongBuyer, {
          networkPassphrase: DEFAULT_NETWORK_PASSPHRASE,
          contractId,
          dealIdHex: deal1IdHex,
          paymentTxHash: deal1PayTx.record.hash,
          nonceHex: bytesToHex(new Uint8Array(randomBytes(16))),
        }),
      ),
    'WRONG_BUYER',
    'wrong buyer post-payment withdrawal',
  );

  const withdrawReq1 = signWithdrawalRequest(buyer, {
    networkPassphrase: DEFAULT_NETWORK_PASSPHRASE,
    contractId,
    dealIdHex: deal1IdHex,
    paymentTxHash: deal1PayTx.record.hash,
    nonceHex: bytesToHex(new Uint8Array(randomBytes(16))),
  });
  const tWithdraw0 = performance.now();
  const delivered = await custodian.withdrawKeyEnvelope(withdrawReq1);
  const withdrawDurationMs = Math.round(performance.now() - tWithdraw0);
  if (
    !verifyEnvelopeCommitment(
      delivered.keyEnvelope,
      delivered.envelopeSaltHex,
      deal1IdHex,
      deal1Attestation.envelopeCommitmentHex,
    )
  ) {
    throw new Error('Delivered envelope failed on-chain commitment verification');
  }
  const tDec0 = performance.now();
  const unwrappedCek = openKeyEnvelope(
    delivered.keyEnvelope,
    buyerKem.secretKey,
    deal1Binding,
    deal1Encrypted.ciphertextSha256Hex,
  );
  const decryptedPng = decryptContent(deal1Encrypted.containerBytes, unwrappedCek, deal1Binding);
  const decryptDurationMs = Number((performance.now() - tDec0).toFixed(2));
  if (Buffer.compare(Buffer.from(decryptedPng), Buffer.from(originalPng)) !== 0) {
    throw new Error('Decrypted PNG does not match fixtures/amara-original.png byte-for-byte');
  }

  // Off-chain replay of identical withdrawal request refused
  const replayWithdrawRefusal = await expectCustodianError(
    () => custodian.withdrawKeyEnvelope(withdrawReq1),
    'REPLAYED_WITHDRAWAL_NONCE',
    'replayed withdrawal request',
  );

  // Interruption / crash recovery (custodian restarted from vault + buyer retries with fresh nonce)
  const restartedCustodian = KeyCustodian.fromVaultSnapshot(
    custodianKp.publicKey(),
    custodianKem,
    finalityReader,
    custodian.exportVaultSnapshot(),
  );
  const recoveryReq = signWithdrawalRequest(buyer, {
    networkPassphrase: DEFAULT_NETWORK_PASSPHRASE,
    contractId,
    dealIdHex: deal1IdHex,
    paymentTxHash: deal1PayTx.record.hash,
    nonceHex: bytesToHex(new Uint8Array(randomBytes(16))),
  });
  const recovered = await restartedCustodian.withdrawKeyEnvelope(recoveryReq);
  const recoveredCek = openKeyEnvelope(
    recovered.keyEnvelope,
    buyerKem.secretKey,
    deal1Binding,
    deal1Encrypted.ciphertextSha256Hex,
  );
  const recoveredPng = decryptContent(deal1Encrypted.containerBytes, recoveredCek, deal1Binding);
  if (Buffer.compare(Buffer.from(recoveredPng), Buffer.from(originalPng)) !== 0) {
    throw new Error('Crash recovery decryption failed');
  }
  console.log(`       Decrypted exact 27,788 B PNG & verified crash recovery (${decryptDurationMs} ms)`);

  // 9. Deal 2: REAL failed payment tx on testnet (insufficient balance -> atomic rollback, zero key!)
  console.log('[9/11] Deal 2: Recording REAL failed insufficient-balance payment tx on testnet...');
  const deal2IdHex = bytesToHex(new Uint8Array(randomBytes(32)));
  const deal2Binding: DealBinding = {
    networkPassphrase: DEFAULT_NETWORK_PASSPHRASE,
    contractId,
    dealIdHex: deal2IdHex,
    sellerPublicKey: seller.publicKey(),
    buyerPublicKey: brokeBuyer.publicKey(),
    custodianPublicKey: custodianKp.publicKey(),
    buyerKemPkSha256Hex: brokeBuyerKem.publicKeySha256Hex,
    zkVerifierContractId: zkDeployment.contract.contractId,
    origCommitmentHex: zkBundle.valid.origCommitmentHex,
    previewCommitmentHex: zkBundle.valid.previewCommitmentHex,
    pngSha256Hex: originalPngSha256Hex,
  };
  const deal2Encrypted = encryptContent(originalPng, deal2Binding);
  trackSecret(deal2Encrypted.cek);

  const deal2Create = await submitSorobanOp(
    rpcServer,
    seller,
    buildCreateDealOp(contractId, {
      dealIdHex: deal2IdHex,
      seller: seller.publicKey(),
      buyer: brokeBuyer.publicKey(),
      custodian: custodianKp.publicKey(),
      token: tokenContractId,
      amountStroops: DEAL2_AMOUNT_STROOPS,
      zkVerifier: zkDeployment.contract.contractId,
      zkProof: zkBundle.valid.proof,
      origCommitmentHex: zkBundle.valid.origCommitmentHex,
      previewCommitmentHex: zkBundle.valid.previewCommitmentHex,
      pngSha256Hex: originalPngSha256Hex,
      ciphertextSha256Hex: deal2Encrypted.ciphertextSha256Hex,
      buyerKemPkSha256Hex: brokeBuyerKem.publicKeySha256Hex,
      expiryLedger,
    }),
    'deal2 create_deal',
  );
  const deal2Attestation = await custodian.verifyAndAcceptCustody({
    binding: deal2Binding,
    token: tokenContractId,
    amountStroops: DEAL2_AMOUNT_STROOPS,
    containerBytes: deal2Encrypted.containerBytes,
    ciphertextSha256Hex: deal2Encrypted.ciphertextSha256Hex,
    buyerKemPublicKey: brokeBuyerKem.publicKey,
    sealedCekForCustodian: sealForCustodian(
      deal2Encrypted.cek,
      custodianKem.publicKey,
      deal2Binding,
      deal2Encrypted.ciphertextSha256Hex,
    ),
    expectedRgbSha256Hex: zkBundle.fixtures.original.sha256Rgb,
  });
  const deal2VaultRec = custodian
    .exportVaultSnapshot()
    .records.find((r) => r.binding.dealIdHex === deal2IdHex)!;
  trackSecret(Buffer.from(deal2VaultRec.envelopeSaltHex, 'hex'));

  const deal2AttestTx = await submitSorobanOp(
    rpcServer,
    custodianKp,
    buildAttestCustodyOp(contractId, {
      dealIdHex: deal2IdHex,
      custodian: custodianKp.publicKey(),
      expectedPngSha256Hex: originalPngSha256Hex,
      expectedCiphertextSha256Hex: deal2Encrypted.ciphertextSha256Hex,
      envelopeCommitmentHex: deal2Attestation.envelopeCommitmentHex,
    }),
    'deal2 attest_custody',
  );

  // Capture exact footprint & auth while brokeBuyer still has 10,000 XLM
  const deal2PayOp = buildPayAndGrantOp(contractId, {
    dealIdHex: deal2IdHex,
    payer: brokeBuyer.publicKey(),
    expectedCiphertextSha256Hex: deal2Encrypted.ciphertextSha256Hex,
    expectedEnvelopeCommitmentHex: deal2Attestation.envelopeCommitmentHex,
  });
  const deal2PaySimBeforeDrain = await simulateOperation(
    rpcServer,
    brokeBuyer.publicKey(),
    deal2PayOp,
  );
  if (!rpc.Api.isSimulationSuccess(deal2PaySimBeforeDrain)) {
    throw new Error('Expected Deal 2 payment simulation before balance drain to succeed');
  }

  // Drain brokeBuyer from 10,000 XLM down to ~50 XLM (< 500 XLM required for Deal 2)
  const drainAccount = await rpcServer.getAccount(brokeBuyer.publicKey());
  const drainTx = new TransactionBuilder(drainAccount, {
    fee: BASE_FEE,
    networkPassphrase: DEFAULT_NETWORK_PASSPHRASE,
  })
    .addOperation(
      Operation.payment({
        destination: seller.publicKey(),
        asset: Asset.native(),
        amount: '9950.0000000',
      }),
    )
    .setTimeout(60)
    .build();
  const drainRes = await sendAndAwaitTx(rpcServer, brokeBuyer, drainTx, 'drain brokeBuyer', 'SUCCESS');
  const brokeBuyerBalanceAfterDrain = await fetchXlmBalanceStroops(brokeBuyer.publicKey());

  // Now submit the real signed pay_and_grant_key_right with insufficient balance -> MUST FAIL ON-CHAIN
  const sellerBeforeFailedPay = await fetchXlmBalanceStroops(seller.publicKey());
  const brokeAccountFresh = await rpcServer.getAccount(brokeBuyer.publicKey());
  const failedPayRaw = new TransactionBuilder(brokeAccountFresh, {
    fee: BASE_FEE,
    networkPassphrase: DEFAULT_NETWORK_PASSPHRASE,
  })
    .addOperation(deal2PayOp)
    .setTimeout(60)
    .build();
  const failedPayAssembled = rpc.assembleTransaction(failedPayRaw, deal2PaySimBeforeDrain).build();
  const deal2FailedPayTx = await sendAndAwaitTx(
    rpcServer,
    brokeBuyer,
    failedPayAssembled,
    'deal2 insufficient_balance FAILED tx',
    'FAILED',
  );
  const sellerAfterFailedPay = await fetchXlmBalanceStroops(seller.publicKey());
  if (sellerAfterFailedPay !== sellerBeforeFailedPay) {
    throw new Error('Seller balance changed after failed payment!');
  }

  // Confirm atomic rollback on-chain AND custodian refusal on the failed tx hash
  const deal2OnChain = await finalityReader.getDeal(contractId, deal2IdHex);
  if (
    !deal2OnChain ||
    deal2OnChain.status !== DELIVERY_STATUS.CustodyAttested ||
    deal2OnChain.entitled ||
    deal2OnChain.paidLedger !== null
  ) {
    throw new Error(`Deal 2 did not roll back atomically: ${JSON.stringify(deal2OnChain)}`);
  }
  const failedPayCustodianRefusal = await expectCustodianError(
    () =>
      custodian.withdrawKeyEnvelope(
        signWithdrawalRequest(brokeBuyer, {
          networkPassphrase: DEFAULT_NETWORK_PASSPHRASE,
          contractId,
          dealIdHex: deal2IdHex,
          paymentTxHash: deal2FailedPayTx.record.hash,
          nonceHex: bytesToHex(new Uint8Array(randomBytes(16))),
        }),
      ),
    'TX_FAILED_ON_CHAIN',
    'custodian refuses failed payment tx',
  );
  console.log(
    `       Recorded REAL failed insufficient-balance tx: ${deal2FailedPayTx.record.hash} (rollback + custodian refusal verified)`,
  );

  // 10. Deal 3: Buyer cancels before payment on testnet
  console.log('[10/11] Deal 3: Create -> attest -> cancel_deal before payment...');
  const deal3IdHex = bytesToHex(new Uint8Array(randomBytes(32)));
  const deal3Binding: DealBinding = {
    networkPassphrase: DEFAULT_NETWORK_PASSPHRASE,
    contractId,
    dealIdHex: deal3IdHex,
    sellerPublicKey: seller.publicKey(),
    buyerPublicKey: buyer.publicKey(),
    custodianPublicKey: custodianKp.publicKey(),
    buyerKemPkSha256Hex: buyerKem.publicKeySha256Hex,
    zkVerifierContractId: zkDeployment.contract.contractId,
    origCommitmentHex: zkBundle.valid.origCommitmentHex,
    previewCommitmentHex: zkBundle.valid.previewCommitmentHex,
    pngSha256Hex: originalPngSha256Hex,
  };
  const deal3Encrypted = encryptContent(originalPng, deal3Binding);
  trackSecret(deal3Encrypted.cek);

  const deal3Create = await submitSorobanOp(
    rpcServer,
    seller,
    buildCreateDealOp(contractId, {
      dealIdHex: deal3IdHex,
      seller: seller.publicKey(),
      buyer: buyer.publicKey(),
      custodian: custodianKp.publicKey(),
      token: tokenContractId,
      amountStroops: DEAL3_AMOUNT_STROOPS,
      zkVerifier: zkDeployment.contract.contractId,
      zkProof: zkBundle.valid.proof,
      origCommitmentHex: zkBundle.valid.origCommitmentHex,
      previewCommitmentHex: zkBundle.valid.previewCommitmentHex,
      pngSha256Hex: originalPngSha256Hex,
      ciphertextSha256Hex: deal3Encrypted.ciphertextSha256Hex,
      buyerKemPkSha256Hex: buyerKem.publicKeySha256Hex,
      expiryLedger,
    }),
    'deal3 create_deal',
  );
  const deal3Attestation = await custodian.verifyAndAcceptCustody({
    binding: deal3Binding,
    token: tokenContractId,
    amountStroops: DEAL3_AMOUNT_STROOPS,
    containerBytes: deal3Encrypted.containerBytes,
    ciphertextSha256Hex: deal3Encrypted.ciphertextSha256Hex,
    buyerKemPublicKey: buyerKem.publicKey,
    sealedCekForCustodian: sealForCustodian(
      deal3Encrypted.cek,
      custodianKem.publicKey,
      deal3Binding,
      deal3Encrypted.ciphertextSha256Hex,
    ),
    expectedRgbSha256Hex: zkBundle.fixtures.original.sha256Rgb,
  });
  const deal3VaultRec = custodian
    .exportVaultSnapshot()
    .records.find((r) => r.binding.dealIdHex === deal3IdHex)!;
  trackSecret(Buffer.from(deal3VaultRec.envelopeSaltHex, 'hex'));

  const deal3AttestTx = await submitSorobanOp(
    rpcServer,
    custodianKp,
    buildAttestCustodyOp(contractId, {
      dealIdHex: deal3IdHex,
      custodian: custodianKp.publicKey(),
      expectedPngSha256Hex: originalPngSha256Hex,
      expectedCiphertextSha256Hex: deal3Encrypted.ciphertextSha256Hex,
      envelopeCommitmentHex: deal3Attestation.envelopeCommitmentHex,
    }),
    'deal3 attest_custody',
  );
  const deal3CancelTx = await submitSorobanOp(
    rpcServer,
    buyer,
    buildCancelDealOp(contractId, deal3IdHex, buyer.publicKey()),
    'deal3 cancel_deal',
  );
  const deal3PayAfterCancelRefusal = await expectSimContractError(
    rpcServer,
    buyer.publicKey(),
    buildPayAndGrantOp(contractId, {
      dealIdHex: deal3IdHex,
      payer: buyer.publicKey(),
      expectedCiphertextSha256Hex: deal3Encrypted.ciphertextSha256Hex,
      expectedEnvelopeCommitmentHex: deal3Attestation.envelopeCommitmentHex,
    }),
    6,
    'pay after cancel',
  );
  const deal3WithdrawRefusal = await expectCustodianError(
    () =>
      custodian.withdrawKeyEnvelope(
        signWithdrawalRequest(buyer, {
          networkPassphrase: DEFAULT_NETWORK_PASSPHRASE,
          contractId,
          dealIdHex: deal3IdHex,
          paymentTxHash: deal3CancelTx.record.hash,
          nonceHex: bytesToHex(new Uint8Array(randomBytes(16))),
        }),
      ),
    'NOT_ENTITLED_ON_CHAIN',
    'withdraw on cancelled deal',
  );
  console.log(`       Deal 3 cancelled on-chain: ${deal3CancelTx.record.hash}`);

  // 11. Persist public artifacts (ciphertext container + legacy/delivery/receipt.json) with zero secrets
  console.log('[11/11] Writing public artifacts legacy/delivery/artifacts/amara-original.enc.bin & legacy/delivery/receipt.json...');
  const artifactsDir = resolve(DELIVERY_ROOT, 'artifacts');
  await mkdir(artifactsDir, { recursive: true });
  const ciphertextRelPath = 'legacy/delivery/artifacts/amara-original.enc.bin';
  await writeFile(resolve(REPO_ROOT, ciphertextRelPath), deal1Encrypted.containerBytes);

  // Final leak check across ALL submitted transaction XDRs
  for (const item of allTxXdrs) {
    assertNoKeyMaterialInBytes(item.xdr, forbiddenSecretBuffers, `submitted tx XDR (${item.label})`);
  }

  const allOnChainTxs = [
    uploadRes.record,
    deployRes.record,
    ttlRecord,
    deal1Create.record,
    deal1AttestTx.record,
    wrongBuyerFailedTx.record,
    deal1PayTx.record,
    deal2Create.record,
    deal2AttestTx.record,
    drainRes.record,
    deal2FailedPayTx.record,
    deal3Create.record,
    deal3AttestTx.record,
    deal3CancelTx.record,
  ];
  const totalFeesStroops = allOnChainTxs.reduce((acc, t) => acc + t.feeChargedStroops, 0);

  const receipt = {
    schema: 'bellrelease-delivery-receipt-v1',
    generatedAtUtc: new Date().toISOString(),
    network: {
      name: 'Stellar Testnet',
      passphrase: DEFAULT_NETWORK_PASSPHRASE,
      rpcUrl: DEFAULT_RPC_URL,
      horizonUrl: DEFAULT_HORIZON_URL,
      protocolVersion: 30,
    },
    trustModel: {
      architecture: 'Explicit Independent Verifying Key Custodian + Atomic On-Chain Payment & Irrevocable Entitlement',
      cryptographicallyEnforcedOnChain: [
        'Groth16 BN254 preview proof verification via cross-contract call to CBJ4QNT5CXGZVQAK7WIHJHOIFZC73EWGRHLBE7TTVPMX4ZRNWWH2B7WA before deal creation',
        'Atomic coupling of token.transfer(buyer -> seller, amount) and irrevocable PaidAndEntitled / KeyEntitlement storage in pay_and_grant_key_right (insufficient balance reverts both)',
        'Role separation (seller != buyer != custodian) and strict require_auth() per role',
        'Binding of orig_commitment, preview_commitment, png_sha256, ciphertext_sha256, buyer_kem_pk_sha256, and salted envelope_commitment',
        'Zero raw key or decryptable envelope ever placed in any simulation, mempool tx, on-chain storage, or event',
      ],
      reliesOnCustodianTrust: [
        'Confidentiality before finality: custodian must not leak CEK or keyEnvelope to buyer before on-chain payment finality',
        'Liveness / availability after finality: custodian must remain reachable to deliver keyEnvelope once RPC confirms PaidAndEntitled',
        'Non-collusion with seller/buyer: custodian independently verifies plaintext PNG, 128x72 RGB structure, and ciphertext AAD before calling attest_custody',
        'PNG-to-Poseidon bridge: custodian checks decrypted PNG SHA-256 and 128x72 RGB SHA-256 against zk/soroban_proof_bundle.json while on-chain Groth16 verifies (orig_commitment, preview_commitment); full trustless verifiable encryption (SNARK over AES-GCM + Poseidon) is explicitly NOT claimed',
      ],
    },
    contract: {
      contractId,
      wasmHashHex: wasmSha256Hex,
      wasmSizeBytes: wasmBytes.length,
      ttlExtendedToLedgers: ttlExtendedTo,
      tokenContractId,
      zkVerifierContractId: zkDeployment.contract.contractId,
      zkVerifierVkSha256Hex: zkDeployment.contract.vkSha256Hex,
      transactions: {
        uploadContractWasm: uploadRes.record,
        createCustomContract: deployRes.record,
        extendFootprintTtl: ttlRecord,
      },
    },
    disposableTestnetAccounts: {
      fundingSource: 'Stellar Testnet Friendbot (ephemeral in-memory keypairs; zero secrets stored or logged)',
      sellerPublicKey: seller.publicKey(),
      buyerPublicKey: buyer.publicKey(),
      custodianPublicKey: custodianKp.publicKey(),
      wrongBuyerPublicKey: wrongBuyer.publicKey(),
      brokeBuyerPublicKey: brokeBuyer.publicKey(),
      buyerKemPkSha256Hex: buyerKem.publicKeySha256Hex,
      brokeBuyerKemPkSha256Hex: brokeBuyerKem.publicKeySha256Hex,
      custodianKemPkSha256Hex: custodianKem.publicKeySha256Hex,
    },
    boundArtifacts: {
      originalPngFile: 'fixtures/amara-original.png',
      originalPngBytes: originalPng.length,
      originalPngSha256Hex,
      originalRgbSha256Hex: zkBundle.fixtures.original.sha256Rgb,
      previewRgbSha256Hex: deal1Attestation.verifiedPreviewRgbSha256Hex,
      zkOrigCommitmentHex: zkBundle.valid.origCommitmentHex,
      zkPreviewCommitmentHex: zkBundle.valid.previewCommitmentHex,
      encryptedCiphertextFile: ciphertextRelPath,
      encryptedCiphertextBytes: deal1Encrypted.containerBytes.length,
      deal1CiphertextSha256Hex: deal1Encrypted.ciphertextSha256Hex,
      deal1CiphertextIvHex: deal1Encrypted.ivHex,
      deal1CiphertextAuthTagHex: deal1Encrypted.authTagHex,
      aeadAlgorithm: 'AES-256-GCM (NIST SP 800-38D)',
      keyWrapAlgorithm: 'ML-KEM-768 (FIPS 203) + HKDF-SHA256 (RFC 5869) + AES-256-GCM',
    },
    deals: {
      nominalPaidDeal: {
        dealIdHex: deal1IdHex,
        buyerPublicKey: buyer.publicKey(),
        amountStroops: DEAL1_AMOUNT_STROOPS.toString(),
        amountXlm: formatStroopsAsXlm(DEAL1_AMOUNT_STROOPS),
        expiryLedger,
        ciphertextSha256Hex: deal1Encrypted.ciphertextSha256Hex,
        envelopeCommitmentHex: deal1Attestation.envelopeCommitmentHex,
        finalStatus: 'PaidAndEntitled',
        sellerBalanceDeltaStroops: sellerDeltaStroops.toString(),
        buyerBalanceBeforeStroops: buyerBalanceBefore.toString(),
        buyerBalanceAfterStroops: buyerBalanceAfter.toString(),
        transactions: {
          createDeal: deal1Create.record,
          attestCustody: deal1AttestTx.record,
          wrongBuyerFailedAttempt: wrongBuyerFailedTx.record,
          payAndGrantKeyRight: deal1PayTx.record,
        },
        offChainChecks: {
          prePaymentWithdrawalRefused: prePaymentKeyRefusal,
          custodianTamperedCiphertextRefused: custodianRefusalTamperedCt,
          custodianRetouchedSubstitutionRefused: custodianRefusalRetouched,
          wrongBuyerPostPaymentWithdrawalRefused: wrongBuyerWithdrawRefusal,
          replayedWithdrawalNonceRefused: replayWithdrawRefusal,
          envelopeCommitmentMatchedOnChain: true,
          decryptedPngMatchesOriginalByteForByte: true,
          crashRecoveryWithCustodianRestartAndFreshNonceSucceeded: true,
        },
      },
      failedPaymentDeal: {
        dealIdHex: deal2IdHex,
        buyerPublicKey: brokeBuyer.publicKey(),
        amountStroops: DEAL2_AMOUNT_STROOPS.toString(),
        amountXlm: formatStroopsAsXlm(DEAL2_AMOUNT_STROOPS),
        brokeBuyerBalanceBeforeAttemptStroops: brokeBuyerBalanceAfterDrain.toString(),
        expiryLedger,
        ciphertextSha256Hex: deal2Encrypted.ciphertextSha256Hex,
        envelopeCommitmentHex: deal2Attestation.envelopeCommitmentHex,
        finalStatus: 'CustodyAttested',
        entitledAfterFailedPayment: false,
        transactions: {
          createDeal: deal2Create.record,
          attestCustody: deal2AttestTx.record,
          drainBuyerBalance: drainRes.record,
          failedPayInsufficientBalance: deal2FailedPayTx.record,
        },
        custodianRefusalOnFailedTx: failedPayCustodianRefusal,
      },
      cancelledDeal: {
        dealIdHex: deal3IdHex,
        buyerPublicKey: buyer.publicKey(),
        amountStroops: DEAL3_AMOUNT_STROOPS.toString(),
        amountXlm: formatStroopsAsXlm(DEAL3_AMOUNT_STROOPS),
        expiryLedger,
        ciphertextSha256Hex: deal3Encrypted.ciphertextSha256Hex,
        envelopeCommitmentHex: deal3Attestation.envelopeCommitmentHex,
        finalStatus: 'Cancelled',
        transactions: {
          createDeal: deal3Create.record,
          attestCustody: deal3AttestTx.record,
          cancelDeal: deal3CancelTx.record,
        },
        custodianRefusalOnCancelledDeal: deal3WithdrawRefusal,
      },
    },
    simulatedRefusals: {
      zkRetouchedOrigCommitment: zkRefusalRetouched,
      zkUpscaledThumbnail: zkRefusalUpscaled,
      zkTamperedProofNegA: zkRefusalTamperedProof,
      payBeforeCustodyAttestation: payBeforeAttestRefusal,
      wrongBuyerOnCustodyAttested: wrongBuyerSimRefusal,
      ciphertextHashSubstitution: ctSubSimRefusal,
      envelopeCommitmentSubstitution: envSubSimRefusal,
      replayPaymentOnPaidDeal: replayPayRefusal,
      cancelAfterPaymentIrrevocability: postPayCancelRefusal,
      payOnCancelledDeal: deal3PayAfterCancelRefusal,
    },
    keyLeakAudit: {
      scannedSubmittedTxCount: allTxXdrs.length,
      keyMaterialAbsentFromAllTxXdrs: true,
      keyMaterialAbsentFromCiphertext: true,
      keyMaterialAbsentFromReceipt: true,
    },
    measurements: {
      wasmSizeBytes: wasmBytes.length,
      originalPngBytes: originalPng.length,
      encryptedContainerBytes: deal1Encrypted.containerBytes.length,
      encryptionOverheadBytes: deal1Encrypted.containerBytes.length - originalPng.length,
      localEncryptMs: encryptDurationMs,
      localDecryptAndMlKemUnwrapMs: decryptDurationMs,
      custodianRpcFinalityWithdrawMs: withdrawDurationMs,
      createDealWithGroth16Instructions: deal1Create.record.simulationInstructions,
      attestCustodyInstructions: deal1AttestTx.record.simulationInstructions,
      payAndGrantInstructions: deal1PayTx.record.simulationInstructions,
      totalRealTestnetFeesStroops: totalFeesStroops,
      totalRealTestnetFeesXlm: formatStroopsAsXlm(totalFeesStroops),
    },
  };

  assertNoSecretLeaks(receipt, 'legacy/delivery/receipt.json');
  const receiptJson = `${JSON.stringify(receipt, null, 2)}\n`;
  assertNoKeyMaterialInBytes(receiptJson, forbiddenSecretBuffers, 'legacy/delivery/receipt.json');
  await writeFile(resolve(DELIVERY_ROOT, 'receipt.json'), receiptJson, 'utf8');

  console.log('=== SUCCESS: All Stellar Testnet scenarios passed and legacy/delivery/receipt.json written with zero secrets. ===');
}

main().catch((err) => {
  console.error('deploy-and-run failed:', err);
  process.exitCode = 1;
});
