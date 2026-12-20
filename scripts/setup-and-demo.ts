import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Address,
  Asset,
  Contract,
  Horizon,
  Keypair,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import {
  CTX_ACCEPT,
  CTX_DELIVER,
  CTX_REJECT,
  DEAL_STATUS,
  type TestnetDeployment,
  type TestnetProof,
  assertNoSecretLeaks,
  buildCanonicalMessage,
  bytesToHex,
  countByteDiffs,
  extractContractErrorCode,
  generateMlDsa65Keypair,
  sha256,
  sha256Utf8,
  signMlDsa65,
  verifyMlDsa65,
} from './lib/pq-core.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');

const HORIZON_URL = process.env.STELLAR_HORIZON_URL ?? 'https://horizon-testnet.stellar.org';
const RPC_URL = process.env.STELLAR_RPC_URL ?? 'https://soroban-testnet.stellar.org';
const NETWORK_PASSPHRASE = process.env.STELLAR_NETWORK_PASSPHRASE ?? Networks.TESTNET;
const FRIENDBOT_URL = 'https://friendbot.stellar.org';

const AMOUNT_STROOPS = 1_000_000_000n; // 100 XLM
const DELIVERY_DEADLINE_OFFSET = 600_000; // ~35 days at 5 s/ledger (< MAX_DEADLINE_LEDGERS = 650_000)
const REVIEW_WINDOW_LEDGERS = 17_280; // ~24 hours at 5 s/ledger
const BASE_FEE = '100000';

function xlmToStroops(xlm: string): bigint {
  const [wholePart = '0', fracPart = ''] = xlm.split('.');
  const paddedFrac = fracPart.padEnd(7, '0').slice(0, 7);
  return BigInt(wholePart) * 10_000_000n + BigInt(paddedFrac);
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

async function fundWithFriendbot(publicKey: string): Promise<void> {
  const res = await fetch(`${FRIENDBOT_URL}?addr=${encodeURIComponent(publicKey)}`);
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Friendbot failed for ${publicKey} (${res.status}): ${body}`);
  }
}

async function getNativeXlmBalance(horizon: Horizon.Server, publicKey: string): Promise<string> {
  const account = await horizon.loadAccount(publicKey);
  const nativeBal = account.balances.find((b) => b.asset_type === 'native');
  if (!nativeBal) {
    throw new Error(`No native XLM balance found for ${publicKey}`);
  }
  return nativeBal.balance;
}

interface SubmittedTxResult {
  hash: string;
  ledger: number;
  returnValue: xdr.ScVal | undefined;
}

async function submitSorobanOperation(
  rpcServer: rpc.Server,
  signer: Keypair,
  operation: xdr.Operation,
  label: string,
): Promise<SubmittedTxResult> {
  const sourceAccount = await rpcServer.getAccount(signer.publicKey());
  const tx = new TransactionBuilder(sourceAccount, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(operation)
    .setTimeout(60)
    .build();

  const sim = await rpcServer.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`[${label}] Simulation failed: ${sim.error}`);
  }

  const prepared = rpc.assembleTransaction(tx, sim).build();
  prepared.sign(signer);

  const sendResp = await rpcServer.sendTransaction(prepared);
  if (sendResp.status === 'ERROR') {
    throw new Error(
      `[${label}] sendTransaction ERROR: ${JSON.stringify(sendResp.errorResult?.toXDR('base64') ?? sendResp)}`,
    );
  }

  const hash = sendResp.hash;
  for (let attempt = 0; attempt < 60; attempt++) {
    const txResp = await rpcServer.getTransaction(hash);
    if (txResp.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return {
        hash,
        ledger: txResp.ledger,
        returnValue: txResp.returnValue,
      };
    }
    if (txResp.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`[${label}] Transaction failed on-chain (hash=${hash})`);
    }
    await sleep(1500);
  }
  throw new Error(`[${label}] Timed out waiting for confirmation (hash=${hash})`);
}

async function simulateSorobanOperation(
  rpcServer: rpc.Server,
  sourcePublicKey: string,
  operation: xdr.Operation,
): Promise<rpc.Api.SimulateTransactionResponse> {
  const sourceAccount = await rpcServer.getAccount(sourcePublicKey);
  const tx = new TransactionBuilder(sourceAccount, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(operation)
    .setTimeout(60)
    .build();
  return rpcServer.simulateTransaction(tx);
}

async function main(): Promise<void> {
  console.log('=== BellRelease (CAP-87 ML-DSA-65) Testnet Setup & E2E Proof ===');

  const rpcServer = new rpc.Server(RPC_URL);
  const horizon = new Horizon.Server(HORIZON_URL);

  // 1. Create disposable testnet accounts + ML-DSA-65 keypairs
  const buyer = Keypair.random();
  const seller = Keypair.random();
  console.log(`[1/10] Funding disposable testnet accounts via Friendbot...`);
  console.log(`       buyer:  ${buyer.publicKey()}`);
  console.log(`       seller: ${seller.publicKey()}`);
  await Promise.all([fundWithFriendbot(buyer.publicKey()), fundWithFriendbot(seller.publicKey())]);

  const sellerPq = generateMlDsa65Keypair();
  const buyerPq = generateMlDsa65Keypair();
  console.log(
    `       Generated ML-DSA-65 keypairs (pk=${sellerPq.publicKey.length}B, sk=${sellerPq.secretKey.length}B)`,
  );

  // Verify native XLM SAC contract ID on Testnet
  const tokenContractId = Asset.native().contractId(NETWORK_PASSPHRASE);
  console.log(`       Native XLM SAC: ${tokenContractId}`);

  // 2. Upload & deploy the shipped Wasm: the milestone deliverable IS this contract's bytecode.
  const originalFileName = 'shipped-contract.wasm';
  const tamperedFileName = 'shipped-contract-tampered.wasm';
  const builtWasm = new Uint8Array(
    await readFile(resolve(REPO_ROOT, 'target/wasm32v1-none/release/bellrelease.wasm')),
  );
  const wasmBytes = new Uint8Array(await readFile(resolve(REPO_ROOT, 'fixtures', originalFileName)));
  if (countByteDiffs(builtWasm, wasmBytes) !== 0) {
    throw new Error(`fixtures/${originalFileName} is stale: copy target/wasm32v1-none/release/bellrelease.wasm`);
  }
  console.log(`[2/10] Uploading and deploying fixtures/${originalFileName} (${wasmBytes.length} B)...`);

  const uploadRes = await submitSorobanOperation(
    rpcServer,
    buyer,
    Operation.uploadContractWasm({ wasm: Buffer.from(wasmBytes) }),
    'uploadContractWasm',
  );
  if (!uploadRes.returnValue) {
    throw new Error('uploadContractWasm did not return a wasmHash');
  }
  const wasmHashNative = scValToNative(uploadRes.returnValue);
  if (!(wasmHashNative instanceof Uint8Array)) {
    throw new Error('uploadContractWasm did not return bytes for wasmHash');
  }
  const wasmHash = Buffer.from(wasmHashNative);

  const deploySalt = randomBytes(32);
  const deployRes = await submitSorobanOperation(
    rpcServer,
    buyer,
    Operation.createCustomContract({
      address: Address.fromString(buyer.publicKey()),
      wasmHash,
      salt: deploySalt,
    }),
    'createCustomContract',
  );
  if (!deployRes.returnValue) {
    throw new Error('createCustomContract did not return a contract address');
  }
  const bellreleaseContractId = scValToNative(deployRes.returnValue);
  if (typeof bellreleaseContractId !== 'string' || !bellreleaseContractId.startsWith('C')) {
    throw new Error(`Unexpected contract ID returned: ${String(bellreleaseContractId)}`);
  }
  console.log(`       Deployed BellRelease contract: ${bellreleaseContractId}`);

  // 3. Hash the shipped Wasm and its 1-byte tampered copy
  console.log('[3/10] Hashing shipped Wasm fixtures...');
  const originalBytes = wasmBytes;
  const tamperedBytes = new Uint8Array(
    await readFile(resolve(REPO_ROOT, 'fixtures', tamperedFileName)),
  );

  const diffCount = countByteDiffs(originalBytes, tamperedBytes);
  if (diffCount !== 1) {
    throw new Error(`Expected fixtures to differ by exactly 1 byte, got ${diffCount}`);
  }

  const originalHash = await sha256(originalBytes);
  const tamperedHash = await sha256(tamperedBytes);
  console.log(`       originalHash: ${bytesToHex(originalHash)}`);
  console.log(`       tamperedHash: ${bytesToHex(tamperedHash)}`);
  if (bytesToHex(originalHash) !== bytesToHex(wasmHash)) {
    throw new Error(`On-chain wasm_hash ${bytesToHex(wasmHash)} differs from sha256(shipped Wasm)`);
  }
  console.log('       sha256(shipped-contract.wasm) === on-chain wasm_hash of the deployed contract');

  // 4. create_deal: buyer deposits 100 XLM
  const latestLedgerResp = await rpcServer.getLatestLedger();
  const deliveryDeadline = latestLedgerResp.sequence + DELIVERY_DEADLINE_OFFSET;
  const dealId = new Uint8Array(randomBytes(32));
  const dealIdHex = bytesToHex(dealId);
  const contract = new Contract(bellreleaseContractId);

  const sellerBalanceBefore = await getNativeXlmBalance(horizon, seller.publicKey());
  console.log(`[4/10] Calling create_deal (100 XLM, dealId=${dealIdHex.slice(0, 16)}...)...`);
  const createDealRes = await submitSorobanOperation(
    rpcServer,
    buyer,
    contract.call(
      'create_deal',
      xdr.ScVal.scvBytes(Buffer.from(dealId)),
      Address.fromString(buyer.publicKey()).toScVal(),
      Address.fromString(seller.publicKey()).toScVal(),
      Address.fromString(tokenContractId).toScVal(),
      nativeToScVal(AMOUNT_STROOPS, { type: 'i128' }),
      xdr.ScVal.scvBytes(Buffer.from(sellerPq.publicKey)),
      xdr.ScVal.scvBytes(Buffer.from(buyerPq.publicKey)),
      nativeToScVal(deliveryDeadline, { type: 'u32' }),
      nativeToScVal(REVIEW_WINDOW_LEDGERS, { type: 'u32' }),
    ),
    'create_deal',
  );
  console.log(`       create_deal tx: ${createDealRes.hash}`);

  // 5. Sign canonical 128-byte message with ML-DSA-65 (FIPS 204)
  console.log('[5/10] Signing 128-byte canonical message with ML-DSA-65 (CTX_DELIVER / CTX_ACCEPT)...');
  const networkId32 = await sha256Utf8(NETWORK_PASSPHRASE);
  const contractId32 = new Uint8Array(StrKey.decodeContract(bellreleaseContractId));
  const canonicalMsg = buildCanonicalMessage(networkId32, contractId32, dealId, originalHash);

  const sellerSigOfOriginal = signMlDsa65(canonicalMsg, sellerPq.secretKey, CTX_DELIVER);
  const buyerSigOfOriginal = signMlDsa65(canonicalMsg, buyerPq.secretKey, CTX_ACCEPT);

  if (!verifyMlDsa65(sellerSigOfOriginal, canonicalMsg, sellerPq.publicKey, CTX_DELIVER)) {
    throw new Error('Local ML-DSA-65 verification failed for sellerSigOfOriginal');
  }
  if (!verifyMlDsa65(buyerSigOfOriginal, canonicalMsg, buyerPq.publicKey, CTX_ACCEPT)) {
    throw new Error('Local ML-DSA-65 verification failed for buyerSigOfOriginal');
  }

  // 6. Simulate tampered deliver -> must fail inside CAP-87 ml_dsa_65_verify
  console.log('[6/10] Simulating deliver(tamperedHash, sellerSigOfOriginal) -> expecting CAP-87 panic...');
  const tamperedSim = await simulateSorobanOperation(
    rpcServer,
    buyer.publicKey(),
    contract.call(
      'deliver',
      xdr.ScVal.scvBytes(Buffer.from(dealId)),
      xdr.ScVal.scvBytes(Buffer.from(tamperedHash)),
      xdr.ScVal.scvBytes(Buffer.from(sellerSigOfOriginal)),
    ),
  );
  if (!rpc.Api.isSimulationError(tamperedSim)) {
    throw new Error('Expected tampered deliver simulation to FAIL, but it succeeded!');
  }
  const tamperedContractErr = extractContractErrorCode(tamperedSim.error);
  if (tamperedContractErr !== null) {
    throw new Error(
      `Expected host panic from ml_dsa_65_verify, but got Contract error #${tamperedContractErr}: ${tamperedSim.error}`,
    );
  }
  const rejectTamperedDeliverError = tamperedSim.error;
  console.log(`       Rejected as expected: ${rejectTamperedDeliverError}`);

  // 7. Submit valid deliver -> Delivered
  console.log('[7/10] Submitting deliver(originalHash, sellerSigOfOriginal)...');
  const deliverRes = await submitSorobanOperation(
    rpcServer,
    buyer,
    contract.call(
      'deliver',
      xdr.ScVal.scvBytes(Buffer.from(dealId)),
      xdr.ScVal.scvBytes(Buffer.from(originalHash)),
      xdr.ScVal.scvBytes(Buffer.from(sellerSigOfOriginal)),
    ),
    'deliver',
  );
  console.log(`       deliver tx: ${deliverRes.hash}`);

  // 8. Submit valid release -> Released (atomic 100 XLM transfer to seller)
  console.log('[8/10] Submitting release(originalHash, buyerSigOfOriginal)...');
  const releaseRes = await submitSorobanOperation(
    rpcServer,
    buyer,
    contract.call(
      'release',
      xdr.ScVal.scvBytes(Buffer.from(dealId)),
      xdr.ScVal.scvBytes(Buffer.from(originalHash)),
      xdr.ScVal.scvBytes(Buffer.from(buyerSigOfOriginal)),
    ),
    'release',
  );
  console.log(`       release tx: ${releaseRes.hash} (ledger ${releaseRes.ledger})`);

  if (releaseRes.returnValue) {
    const releasedDeal = scValToNative(releaseRes.returnValue) as { status?: number };
    if (Number(releasedDeal.status) !== DEAL_STATUS.Released) {
      throw new Error(`Expected Released (3), got status=${String(releasedDeal.status)}`);
    }
  }

  const sellerBalanceAfter = await getNativeXlmBalance(horizon, seller.publicKey());
  const deltaStroops = xlmToStroops(sellerBalanceAfter) - xlmToStroops(sellerBalanceBefore);
  if (deltaStroops !== AMOUNT_STROOPS) {
    throw new Error(
      `Unexpected seller balance delta: before=${sellerBalanceBefore}, after=${sellerBalanceAfter}, deltaStroops=${deltaStroops}`,
    );
  }
  console.log(
    `       Seller balance: ${sellerBalanceBefore} -> ${sellerBalanceAfter} XLM (+100 XLM exact)`,
  );

  // 9. Simulate replay release -> must fail with Error(Contract, #6) (InvalidState)
  console.log('[9/10] Simulating replay release -> expecting Error(Contract, #6) (InvalidState)...');
  const replaySim = await simulateSorobanOperation(
    rpcServer,
    buyer.publicKey(),
    contract.call(
      'release',
      xdr.ScVal.scvBytes(Buffer.from(dealId)),
      xdr.ScVal.scvBytes(Buffer.from(originalHash)),
      xdr.ScVal.scvBytes(Buffer.from(buyerSigOfOriginal)),
    ),
  );
  if (!rpc.Api.isSimulationError(replaySim)) {
    throw new Error('Expected replay release simulation to FAIL, but it succeeded!');
  }
  const replayErrCode = extractContractErrorCode(replaySim.error);
  if (replayErrCode !== 6) {
    throw new Error(`Expected Error(Contract, #6), got: ${replaySim.error}`);
  }
  const rejectReplayReleaseError = replaySim.error;
  console.log(`       Replay rejected as expected: ${rejectReplayReleaseError}`);

  // 9b. Second deal (10 XLM): deliver -> contest(CTX_REJECT) -> Disputed, claim blocked (#6)
  console.log('[9b/10] Creating 2nd deal (10 XLM) to prove contest() -> Disputed blocks claim()...');
  const disputedDealId = randomBytes(32);
  const disputedDealIdHex = bytesToHex(disputedDealId);
  const disputedAmount = 100_000_000n; // 10 XLM
  await submitSorobanOperation(
    rpcServer,
    buyer,
    contract.call(
      'create_deal',
      xdr.ScVal.scvBytes(Buffer.from(disputedDealId)),
      new Address(buyer.publicKey()).toScVal(),
      new Address(seller.publicKey()).toScVal(),
      new Address(tokenContractId).toScVal(),
      nativeToScVal(disputedAmount, { type: 'i128' }),
      xdr.ScVal.scvBytes(Buffer.from(sellerPq.publicKey)),
      xdr.ScVal.scvBytes(Buffer.from(buyerPq.publicKey)),
      nativeToScVal(deliveryDeadline, { type: 'u32' }),
      nativeToScVal(REVIEW_WINDOW_LEDGERS, { type: 'u32' }),
    ),
    'create_deal (disputed)',
  );
  const disputedMsg = buildCanonicalMessage(
    networkId32,
    contractId32,
    disputedDealId,
    originalHash,
  );
  const disputedDeliverSig = signMlDsa65(disputedMsg, sellerPq.secretKey, CTX_DELIVER);
  const disputedRejectSig = signMlDsa65(disputedMsg, buyerPq.secretKey, CTX_REJECT);
  await submitSorobanOperation(
    rpcServer,
    buyer,
    contract.call(
      'deliver',
      xdr.ScVal.scvBytes(Buffer.from(disputedDealId)),
      xdr.ScVal.scvBytes(Buffer.from(originalHash)),
      xdr.ScVal.scvBytes(Buffer.from(disputedDeliverSig)),
    ),
    'deliver (disputed)',
  );
  const contestRes = await submitSorobanOperation(
    rpcServer,
    buyer,
    contract.call(
      'contest',
      xdr.ScVal.scvBytes(Buffer.from(disputedDealId)),
      xdr.ScVal.scvBytes(Buffer.from(originalHash)),
      xdr.ScVal.scvBytes(Buffer.from(disputedRejectSig)),
    ),
    'contest',
  );
  console.log(`       contest tx: ${contestRes.hash}`);
  const disputedClaimSim = await simulateSorobanOperation(
    rpcServer,
    buyer.publicKey(),
    contract.call('claim', xdr.ScVal.scvBytes(Buffer.from(disputedDealId))),
  );
  if (!rpc.Api.isSimulationError(disputedClaimSim) || extractContractErrorCode(disputedClaimSim.error) !== 6) {
    throw new Error(`Expected claim on Disputed deal to fail with #6, got: ${JSON.stringify(disputedClaimSim)}`);
  }
  const rejectDisputedClaimError = disputedClaimSim.error;
  console.log(`       claim() on Disputed deal blocked as expected: ${rejectDisputedClaimError}`);

  // 10. Write public deployment & proof JSON artifacts (zero secrets)
  console.log('[10/10] Writing deployments/testnet.json and deployments/testnet-proof.json...');
  const deployment: TestnetDeployment = {
    network: 'testnet',
    horizonUrl: HORIZON_URL,
    rpcUrl: RPC_URL,
    networkPassphrase: NETWORK_PASSPHRASE,
    assetCode: 'XLM',
    tokenContractId,
    bellreleaseContractId,
    buyerPublicKey: buyer.publicKey(),
    sellerPublicKey: seller.publicKey(),
    dealIdHex,
    amountStroops: AMOUNT_STROOPS.toString(),
    deliveryDeadline,
    reviewWindowLedgers: REVIEW_WINDOW_LEDGERS,
    deployedAt: new Date().toISOString(),
  };

  const proof: TestnetProof = {
    dealIdHex,
    originalFileName,
    originalFileHashHex: bytesToHex(originalHash),
    tamperedFileName,
    tamperedFileHashHex: bytesToHex(tamperedHash),
    createDealTxHash: createDealRes.hash,
    rejectTamperedDeliverError,
    deliverTxHash: deliverRes.hash,
    releaseTxHash: releaseRes.hash,
    releaseLedger: releaseRes.ledger,
    rejectReplayReleaseError,
    sellerBalanceBefore,
    sellerBalanceAfter,
    disputedDealIdHex,
    contestTxHash: contestRes.hash,
    rejectDisputedClaimError,
    canonicalMessageHex: bytesToHex(canonicalMsg),
    sellerPqPublicKeyHex: bytesToHex(sellerPq.publicKey),
    deliveredSigHex: bytesToHex(sellerSigOfOriginal),
    buyerPqPublicKeyHex: bytesToHex(buyerPq.publicKey),
    acceptSigHex: bytesToHex(buyerSigOfOriginal),
  };

  assertNoSecretLeaks(deployment, 'deployments/testnet.json');
  assertNoSecretLeaks(proof, 'deployments/testnet-proof.json');

  const deploymentsDir = resolve(REPO_ROOT, 'deployments');
  await mkdir(deploymentsDir, { recursive: true });
  await writeFile(
    resolve(deploymentsDir, 'testnet.json'),
    `${JSON.stringify(deployment, null, 2)}\n`,
    'utf8',
  );
  await writeFile(
    resolve(deploymentsDir, 'testnet-proof.json'),
    `${JSON.stringify(proof, null, 2)}\n`,
    'utf8',
  );

  console.log('=== DONE: Testnet deployment and proof artifacts written with zero secrets. ===');
}

main().catch((err) => {
  console.error('setup-and-demo failed:', err);
  process.exitCode = 1;
});
