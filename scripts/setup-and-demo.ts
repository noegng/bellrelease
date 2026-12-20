import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Address,
  Asset,
  Contract,
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
  StrKey,
  type Transaction,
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
const SIDE_DEAL_STROOPS = 100_000_000n; // 10 XLM for the disputed, pending and Wasm deals
const DELIVERY_DEADLINE_OFFSET = 640_000; // ~37 days at 5 s/ledger (< MAX_DEADLINE_LEDGERS = 650_000)
/** Ledgers to keep the contract instance and code alive: past judging, then testnet may archive them. */
const CONTRACT_TTL_LEDGERS = [1_000_000, 500_000];
const REVIEW_WINDOW_LEDGERS = 17_280; // ~24 hours at 5 s/ledger
const BASE_FEE = '100000';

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

interface SubmittedTxResult {
  hash: string;
  ledger: number;
  returnValue: xdr.ScVal | undefined;
}

async function sendAndConfirm(
  rpcServer: rpc.Server,
  signer: Keypair,
  prepared: Transaction,
  label: string,
): Promise<SubmittedTxResult> {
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


// Failed simulations contain no footprint. Estimate on a valid sibling call,
// then assemble and sign the actual rejected operation on testnet only.
async function recordFailure(server: rpc.Server, signer: Keypair, op: xdr.Operation,
  budget: rpc.Api.SimulateTransactionSuccessResponse): Promise<string> {
  if (NETWORK_PASSPHRASE !== Networks.TESTNET) throw new Error('Testnet only');
  const account = await server.getAccount(signer.publicKey());
  const raw = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(op).setTimeout(60).build();
  const tx = rpc.assembleTransaction(raw, budget).build();
  tx.sign(signer);
  const sent = await server.sendTransaction(tx);
  if (sent.status !== 'PENDING') throw new Error('Not admitted: ' + sent.status);
  for (let i = 0; i < 40; i++) {
    await sleep(1200);
    const result = await server.getTransaction(sent.hash);
    if (result.status === 'FAILED') {
      console.log('Recorded failure', sent.hash, result.ledger);
      return sent.hash;
    }
    if (result.status === 'SUCCESS') throw new Error('Unexpected success: ' + sent.hash);
  }
  throw new Error('Unconfirmed: ' + sent.hash);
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
  return sendAndConfirm(rpcServer, signer, rpc.assembleTransaction(tx, sim).build(), label);
}

/** Keeps the contract instance and its Wasm code alive on testnet for `ledgers` more ledgers. */
async function extendContractTtl(
  rpcServer: rpc.Server,
  signer: Keypair,
  contractId: string,
  wasmHash: Buffer,
  ledgers: number,
): Promise<SubmittedTxResult> {
  const sourceAccount = await rpcServer.getAccount(signer.publicKey());
  const codeKey = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: wasmHash }));
  const tx = new TransactionBuilder(sourceAccount, { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(Operation.extendFootprintTtl({ extendTo: ledgers }))
    .setSorobanData(new SorobanDataBuilder().setReadOnly([new Contract(contractId).getFootprint(), codeKey]).build())
    .setTimeout(60)
    .build();
  return sendAndConfirm(rpcServer, signer, await rpcServer.prepareTransaction(tx), 'extendFootprintTtl');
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


const bytesArg = (bytes: Uint8Array): xdr.ScVal => xdr.ScVal.scvBytes(Buffer.from(bytes));

async function readFixture(name: string): Promise<Uint8Array> {
  return new Uint8Array(await readFile(resolve(REPO_ROOT, 'fixtures', name)));
}

/** Simulates a call that must fail inside CAP-87 `ml_dsa_65_verify` (a host error, not a contract error). */
async function expectCap87Rejection(
  rpcServer: rpc.Server,
  source: string,
  operation: xdr.Operation,
  label: string,
): Promise<string> {
  const sim = await simulateSorobanOperation(rpcServer, source, operation);
  if (!rpc.Api.isSimulationError(sim)) {
    throw new Error(`[${label}] Expected a CAP-87 rejection, but the simulation succeeded`);
  }
  if (extractContractErrorCode(sim.error) !== null) {
    throw new Error(`[${label}] Expected a CAP-87 host error, got: ${sim.error}`);
  }
  return sim.error;
}

async function main(): Promise<void> {
  console.log('=== BellRelease (CAP-87 ML-DSA-65) Testnet Setup & E2E Proof: Amara’s photo ===');

  const rpcServer = new rpc.Server(RPC_URL);

  // 1. Disposable testnet accounts (Friendbot) + ML-DSA-65 keypairs, all in memory only.
  const buyer = Keypair.random(); // the press agency
  const seller = Keypair.random(); // Amara, the photographer
  console.log('[1/11] Funding disposable testnet accounts via Friendbot...');
  console.log(`       agency (buyer):    ${buyer.publicKey()}`);
  console.log(`       Amara (seller):    ${seller.publicKey()}`);
  await Promise.all([fundWithFriendbot(buyer.publicKey()), fundWithFriendbot(seller.publicKey())]);
  const sellerPq = generateMlDsa65Keypair();
  const buyerPq = generateMlDsa65Keypair();
  const tokenContractId = Asset.native().contractId(NETWORK_PASSPHRASE);

  // 2. Deploy the escrow. Its own Wasm doubles as the "any file" example (deal D below).
  const wasmFileName = 'shipped-contract.wasm';
  const wasmTamperedFileName = 'shipped-contract-tampered.wasm';
  const builtWasm = new Uint8Array(await readFile(resolve(REPO_ROOT, 'target/wasm32v1-none/release/bellrelease.wasm')));
  const wasmBytes = await readFixture(wasmFileName);
  if (countByteDiffs(builtWasm, wasmBytes) !== 0) {
    throw new Error(`fixtures/${wasmFileName} is stale: copy target/wasm32v1-none/release/bellrelease.wasm`);
  }
  console.log(`[2/11] Uploading and deploying fixtures/${wasmFileName} (${wasmBytes.length} B)...`);
  const uploadRes = await submitSorobanOperation(
    rpcServer,
    buyer,
    Operation.uploadContractWasm({ wasm: Buffer.from(wasmBytes) }),
    'uploadContractWasm',
  );
  const wasmHashNative = uploadRes.returnValue ? scValToNative(uploadRes.returnValue) : undefined;
  if (!(wasmHashNative instanceof Uint8Array)) {
    throw new Error('uploadContractWasm did not return bytes for wasmHash');
  }
  const wasmHash = Buffer.from(wasmHashNative);
  const deployRes = await submitSorobanOperation(
    rpcServer,
    buyer,
    Operation.createCustomContract({ address: Address.fromString(buyer.publicKey()), wasmHash, salt: randomBytes(32) }),
    'createCustomContract',
  );
  const bellreleaseContractId = deployRes.returnValue ? scValToNative(deployRes.returnValue) : undefined;
  if (typeof bellreleaseContractId !== 'string' || !bellreleaseContractId.startsWith('C')) {
    throw new Error(`Unexpected contract ID returned: ${String(bellreleaseContractId)}`);
  }
  console.log(`       Deployed BellRelease contract: ${bellreleaseContractId}`);

  let contractTtlExtendedBy = 0;
  for (const ledgers of CONTRACT_TTL_LEDGERS) {
    try {
      await extendContractTtl(rpcServer, buyer, bellreleaseContractId, wasmHash, ledgers);
      contractTtlExtendedBy = ledgers;
      console.log(`       Contract instance + code TTL extended by ${ledgers} ledgers`);
      break;
    } catch (err) {
      console.log(`       TTL extension by ${ledgers} ledgers failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (contractTtlExtendedBy === 0) {
    throw new Error('Could not extend the contract TTL');
  }

  // 3. Hash the photo, its retouched copy, and the Wasm pair.
  console.log('[3/11] Hashing fixtures...');
  const originalFileName = 'amara-original.png';
  const tamperedFileName = 'amara-retouched.png';
  const originalHash = await sha256(await readFixture(originalFileName));
  const tamperedHash = await sha256(await readFixture(tamperedFileName));
  const wasmTampered = await readFixture(wasmTamperedFileName);
  if (countByteDiffs(wasmBytes, wasmTampered) !== 1) {
    throw new Error('Expected the Wasm fixtures to differ by exactly 1 byte');
  }
  const wasmFileHash = await sha256(wasmBytes);
  const wasmTamperedFileHash = await sha256(wasmTampered);
  if (bytesToHex(wasmFileHash) !== bytesToHex(wasmHash)) {
    throw new Error(`On-chain wasm_hash ${bytesToHex(wasmHash)} differs from sha256(${wasmFileName})`);
  }
  console.log(`       ${originalFileName}:  ${bytesToHex(originalHash)}`);
  console.log(`       ${tamperedFileName}: ${bytesToHex(tamperedHash)}`);

  const contract = new Contract(bellreleaseContractId);
  const networkId32 = await sha256Utf8(NETWORK_PASSPHRASE);
  const contractId32 = new Uint8Array(StrKey.decodeContract(bellreleaseContractId));
  const deliveryDeadline = (await rpcServer.getLatestLedger()).sequence + DELIVERY_DEADLINE_OFFSET;

  /** create_deal by the agency; returns the deal id and the canonical message for `fileHash`. */
  async function createDeal(amount: bigint, fileHash: Uint8Array, label: string) {
    const dealId = new Uint8Array(randomBytes(32));
    const res = await submitSorobanOperation(
      rpcServer,
      buyer,
      contract.call(
        'create_deal',
        bytesArg(dealId),
        Address.fromString(buyer.publicKey()).toScVal(),
        Address.fromString(seller.publicKey()).toScVal(),
        Address.fromString(tokenContractId).toScVal(),
        nativeToScVal(amount, { type: 'i128' }),
        bytesArg(sellerPq.publicKey),
        bytesArg(buyerPq.publicKey),
        nativeToScVal(deliveryDeadline, { type: 'u32' }),
        nativeToScVal(REVIEW_WINDOW_LEDGERS, { type: 'u32' }),
      ),
      label,
    );
    const message = buildCanonicalMessage(networkId32, contractId32, dealId, fileHash);
    return { dealId, dealIdHex: bytesToHex(dealId), message, txHash: res.hash };
  }

  const deliverOp = (dealId: Uint8Array, fileHash: Uint8Array, sig: Uint8Array): xdr.Operation =>
    contract.call('deliver', bytesArg(dealId), bytesArg(fileHash), bytesArg(sig));

  // 4. Deal A: the agency escrows 100 XLM for Amara's photo.
  console.log('[4/11] Deal A: create_deal (100 XLM) on sha256(amara-original.png)...');
  const dealA = await createDeal(AMOUNT_STROOPS, originalHash, 'create_deal');
  console.log(`       create_deal tx: ${dealA.txHash}`);

  // 5. Amara seals the original; the agency signs acceptance of the same bytes.
  console.log('[5/11] Signing the 128-byte canonical message with ML-DSA-65 (deliver:v1 / accept:v1)...');
  const sellerSigOfOriginal = signMlDsa65(dealA.message, sellerPq.secretKey, CTX_DELIVER);
  const buyerSigOfOriginal = signMlDsa65(dealA.message, buyerPq.secretKey, CTX_ACCEPT);
  if (
    !verifyMlDsa65(sellerSigOfOriginal, dealA.message, sellerPq.publicKey, CTX_DELIVER) ||
    !verifyMlDsa65(buyerSigOfOriginal, dealA.message, buyerPq.publicKey, CTX_ACCEPT)
  ) {
    throw new Error('Local ML-DSA-65 verification failed');
  }

  // 6. The retouched photo cannot reuse the original's seal.
  console.log('[6/11] Simulating deliver(retouched photo, seal of the original) -> expecting CAP-87 rejection...');
  const rejectTamperedDeliverError = await expectCap87Rejection(
    rpcServer,
    buyer.publicKey(),
    deliverOp(dealA.dealId, tamperedHash, sellerSigOfOriginal),
    'deliver retouched',
  );
  console.log(`       Rejected as expected: ${rejectTamperedDeliverError}`);

  const budget = await simulateSorobanOperation(rpcServer, seller.publicKey(),
    deliverOp(dealA.dealId, originalHash, sellerSigOfOriginal));
  if (!rpc.Api.isSimulationSuccess(budget)) throw new Error('Missing delivery budget');
  const retouched = await recordFailure(rpcServer, seller,
    deliverOp(dealA.dealId, tamperedHash, sellerSigOfOriginal), budget);

  // 7. Deliver the original, then release with the agency's ML-DSA-65 acceptance.
  console.log('[7/11] Submitting deliver(original) then release(original)...');
  const deliverRes = await submitSorobanOperation(
    rpcServer,
    seller,
    deliverOp(dealA.dealId, originalHash, sellerSigOfOriginal),
    'deliver',
  );
  console.log(`       deliver tx: ${deliverRes.hash}`);
  const releaseRes = await submitSorobanOperation(
    rpcServer,
    seller,
    contract.call('release', bytesArg(dealA.dealId), bytesArg(originalHash), bytesArg(buyerSigOfOriginal)),
    'release',
  );
  console.log(`       release tx: ${releaseRes.hash} (ledger ${releaseRes.ledger})`);
  const releasedDeal = releaseRes.returnValue ? (scValToNative(releaseRes.returnValue) as { status?: number }) : {};
  if (Number(releasedDeal.status) !== DEAL_STATUS.Released) {
    throw new Error(`Expected Released (3), got status=${String(releasedDeal.status)}`);
  }

  // 8. A replayed release is refused.
  console.log('[8/11] Simulating replay release -> expecting Error(Contract, #6) (InvalidState)...');
  const replaySim = await simulateSorobanOperation(
    rpcServer,
    buyer.publicKey(),
    contract.call('release', bytesArg(dealA.dealId), bytesArg(originalHash), bytesArg(buyerSigOfOriginal)),
  );
  if (!rpc.Api.isSimulationError(replaySim) || extractContractErrorCode(replaySim.error) !== 6) {
    throw new Error(`Expected Error(Contract, #6), got: ${JSON.stringify(replaySim)}`);
  }
  const rejectReplayReleaseError = replaySim.error;

  // 9. Deal B: delivered, then contested by the agency -> Disputed, claim() blocked.
  console.log('[9/11] Deal B (10 XLM): deliver -> contest (reject:v1) -> Disputed, claim blocked...');
  const dealB = await createDeal(SIDE_DEAL_STROOPS, originalHash, 'create_deal (disputed)');
  await submitSorobanOperation(
    rpcServer,
    seller,
    deliverOp(dealB.dealId, originalHash, signMlDsa65(dealB.message, sellerPq.secretKey, CTX_DELIVER)),
    'deliver (disputed)',
  );
  const contestRes = await submitSorobanOperation(
    rpcServer,
    buyer,
    contract.call(
      'contest',
      bytesArg(dealB.dealId),
      bytesArg(originalHash),
      bytesArg(signMlDsa65(dealB.message, buyerPq.secretKey, CTX_REJECT)),
    ),
    'contest',
  );
  console.log(`       contest tx: ${contestRes.hash}`);
  const disputedClaimSim = await simulateSorobanOperation(
    rpcServer,
    buyer.publicKey(),
    contract.call('claim', bytesArg(dealB.dealId)),
  );
  if (!rpc.Api.isSimulationError(disputedClaimSim) || extractContractErrorCode(disputedClaimSim.error) !== 6) {
    throw new Error(`Expected claim on Disputed deal to fail with #6, got: ${JSON.stringify(disputedClaimSim)}`);
  }
  const rejectDisputedClaimError = disputedClaimSim.error;

  // 10. Deal C stays Funded: the page simulates a real deliver of the judge's retouch against it.
  console.log('[10/11] Deal C (10 XLM) left Funded, with Amara’s public seal of the original...');
  const dealC = await createDeal(SIDE_DEAL_STROOPS, originalHash, 'create_deal (pending)');
  const pendingDeliverSig = signMlDsa65(dealC.message, sellerPq.secretKey, CTX_DELIVER);
  const rejectPendingTamperedDeliverError = await expectCap87Rejection(
    rpcServer,
    buyer.publicKey(),
    deliverOp(dealC.dealId, tamperedHash, pendingDeliverSig),
    'deliver retouched (pending)',
  );
  const pendingOriginalSim = await simulateSorobanOperation(
    rpcServer,
    buyer.publicKey(),
    deliverOp(dealC.dealId, originalHash, pendingDeliverSig),
  );
  if (!rpc.Api.isSimulationSuccess(pendingOriginalSim)) {
    throw new Error('Expected deliver(original) on the pending deal to pass in simulation');
  }

  // 11. Deal D: the same escrow on a Soroban Wasm, the deployed contract's own bytecode.
  console.log('[11/11] Deal D (10 XLM): deliver the deployed contract’s own Wasm...');
  const dealD = await createDeal(SIDE_DEAL_STROOPS, wasmFileHash, 'create_deal (wasm)');
  const wasmDeliverRes = await submitSorobanOperation(
    rpcServer,
    seller,
    deliverOp(dealD.dealId, wasmFileHash, signMlDsa65(dealD.message, sellerPq.secretKey, CTX_DELIVER)),
    'deliver (wasm)',
  );

  console.log('Writing deployments/testnet.json and deployments/testnet-proof.json...');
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
    dealIdHex: dealA.dealIdHex,
    amountStroops: AMOUNT_STROOPS.toString(),
    deliveryDeadline,
    reviewWindowLedgers: REVIEW_WINDOW_LEDGERS,
    deployedAt: new Date().toISOString(),
  };

  const proof: TestnetProof = {
    failedTransactions: { retouched },
    dealIdHex: dealA.dealIdHex,
    originalFileName,
    originalFileHashHex: bytesToHex(originalHash),
    tamperedFileName,
    tamperedFileHashHex: bytesToHex(tamperedHash),
    createDealTxHash: dealA.txHash,
    rejectTamperedDeliverError,
    deliverTxHash: deliverRes.hash,
    releaseTxHash: releaseRes.hash,
    releaseLedger: releaseRes.ledger,
    rejectReplayReleaseError,
    disputedDealIdHex: dealB.dealIdHex,
    contestTxHash: contestRes.hash,
    rejectDisputedClaimError,
    pendingDealIdHex: dealC.dealIdHex,
    pendingDeliverSigHex: bytesToHex(pendingDeliverSig),
    rejectPendingTamperedDeliverError,
    wasmDealIdHex: dealD.dealIdHex,
    wasmFileName,
    wasmFileHashHex: bytesToHex(wasmFileHash),
    wasmTamperedFileName,
    wasmTamperedFileHashHex: bytesToHex(wasmTamperedFileHash),
    wasmDeliverTxHash: wasmDeliverRes.hash,
    canonicalMessageHex: bytesToHex(dealA.message),
    sellerPqPublicKeyHex: bytesToHex(sellerPq.publicKey),
    deliveredSigHex: bytesToHex(sellerSigOfOriginal),
    buyerPqPublicKeyHex: bytesToHex(buyerPq.publicKey),
    acceptSigHex: bytesToHex(buyerSigOfOriginal),
  };

  assertNoSecretLeaks(deployment, 'deployments/testnet.json');
  assertNoSecretLeaks(proof, 'deployments/testnet-proof.json');

  const deploymentsDir = resolve(REPO_ROOT, 'deployments');
  await mkdir(deploymentsDir, { recursive: true });
  await writeFile(resolve(deploymentsDir, 'testnet.json'), `${JSON.stringify(deployment, null, 2)}\n`, 'utf8');
  await writeFile(resolve(deploymentsDir, 'testnet-proof.json'), `${JSON.stringify(proof, null, 2)}\n`, 'utf8');

  console.log('=== DONE: Testnet deployment and proof artifacts written with zero secrets. ===');
}

main().catch((err) => {
  console.error('setup-and-demo failed:', err);
  process.exitCode = 1;
});
