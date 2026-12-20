import { readdir, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Contract,
  Horizon,
  StrKey,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import {
  DEAL_STATUS,
  ML_DSA_65_SIGNATURE_BYTES,
  type TestnetDeployment,
  type TestnetProof,
  assertNoSecretLeaks,
  bytesToHex,
  countByteDiffs,
  extractContractErrorCode,
  hexToBytes,
  receiptFromProof,
  sha256,
  verifyPortableReceipt,
} from './lib/pq-core.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const BASE_FEE = '100000';

function xlmToStroops(xlm: string): bigint {
  const [wholePart = '0', fracPart = ''] = xlm.split('.');
  const paddedFrac = fracPart.padEnd(7, '0').slice(0, 7);
  return BigInt(wholePart) * 10_000_000n + BigInt(paddedFrac);
}

function toUint8Array(val: unknown): Uint8Array {
  if (val instanceof Uint8Array) {
    return val;
  }
  if (Array.isArray(val)) {
    return new Uint8Array(val as number[]);
  }
  throw new Error(`Expected bytes (Uint8Array/Buffer), got ${typeof val}`);
}

async function simulateReadOnly(
  rpcServer: rpc.Server,
  sourcePublicKey: string,
  networkPassphrase: string,
  operation: xdr.Operation,
): Promise<rpc.Api.SimulateTransactionResponse> {
  const sourceAccount = await rpcServer.getAccount(sourcePublicKey);
  const tx = new TransactionBuilder(sourceAccount, {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(operation)
    .setTimeout(60)
    .build();
  return rpcServer.simulateTransaction(tx);
}

async function main(): Promise<void> {
  console.log('=== BellRelease (CAP-87 ML-DSA-65) Zero-Secret Testnet Verification ===');

  const deploymentsDir = resolve(REPO_ROOT, 'deployments');

  // 1. Check zero secrets across all deployments/*.json
  console.log('[1/8] Checking deployments/*.json for secret leaks...');
  const files = (await readdir(deploymentsDir)).filter((f) => f.endsWith('.json'));
  if (!files.includes('testnet.json') || !files.includes('testnet-proof.json')) {
    throw new Error(
      `Missing required deployment artifacts in ${deploymentsDir} (found: ${files.join(', ')})`,
    );
  }
  for (const file of files) {
    const raw = await readFile(resolve(deploymentsDir, file), 'utf8');
    assertNoSecretLeaks(raw, `deployments/${file} (raw)`);
    assertNoSecretLeaks(JSON.parse(raw), `deployments/${file} (json)`);
  }
  const deployment = JSON.parse(
    await readFile(resolve(deploymentsDir, 'testnet.json'), 'utf8'),
  ) as TestnetDeployment;
  const proof = JSON.parse(
    await readFile(resolve(deploymentsDir, 'testnet-proof.json'), 'utf8'),
  ) as TestnetProof;
  console.log(`      PASS — ${files.length} deployment file(s) clean (0 secrets).`);

  // 2. Check fixtures differ by 1 byte & SHA-256 hashes match proof
  console.log('[2/8] Verifying shipped Wasm fixtures (1-byte diff, SHA-256 match, offline FIPS 204 receipt)...');
  const originalBytes = new Uint8Array(
    await readFile(resolve(REPO_ROOT, 'fixtures', proof.originalFileName)),
  );
  const tamperedBytes = new Uint8Array(
    await readFile(resolve(REPO_ROOT, 'fixtures', proof.tamperedFileName)),
  );
  const diffCount = countByteDiffs(originalBytes, tamperedBytes);
  if (diffCount !== 1) {
    throw new Error(`Expected fixtures to differ by exactly 1 byte, got ${diffCount}`);
  }
  const originalHash = await sha256(originalBytes);
  const tamperedHash = await sha256(tamperedBytes);
  const originalHashHex = bytesToHex(originalHash);
  const tamperedHashHex = bytesToHex(tamperedHash);
  if (originalHashHex !== proof.originalFileHashHex) {
    throw new Error(
      `Original file SHA-256 mismatch: computed=${originalHashHex}, proof=${proof.originalFileHashHex}`,
    );
  }
  if (tamperedHashHex !== proof.tamperedFileHashHex) {
    throw new Error(
      `Tampered file SHA-256 mismatch: computed=${tamperedHashHex}, proof=${proof.tamperedFileHashHex}`,
    );
  }
  const receipt = receiptFromProof(deployment, proof);
  if (receipt.deal_id !== proof.dealIdHex || receipt.wasm_hash !== originalHashHex) {
    throw new Error('Receipt canonical message does not bind deal_id || wasm_hash');
  }
  if (!(await verifyPortableReceipt(receipt))) {
    throw new Error('Portable receipt signatures do not verify offline (FIPS 204)');
  }
  console.log(`      PASS — 1-byte diff verified; SHA-256 digests match proof; receipt verifies offline.`);

  const rpcUrl = process.env.STELLAR_RPC_URL ?? deployment.rpcUrl;
  const horizonUrl = process.env.STELLAR_HORIZON_URL ?? deployment.horizonUrl;
  const networkPassphrase = process.env.STELLAR_NETWORK_PASSPHRASE ?? deployment.networkPassphrase;

  const rpcServer = new rpc.Server(rpcUrl);
  const horizon = new Horizon.Server(horizonUrl);
  const contract = new Contract(deployment.bellreleaseContractId);
  const dealIdBytes = hexToBytes(deployment.dealIdHex);

  // 3. Live RPC get_deal(deal_id): status === Released (3) & delivered_hash === originalHash
  console.log('[3/8] Calling get_deal(deal_id) and reading the deployed contract wasm_hash on Soroban RPC...');
  const getDealSim = await simulateReadOnly(
    rpcServer,
    deployment.buyerPublicKey,
    networkPassphrase,
    contract.call('get_deal', xdr.ScVal.scvBytes(Buffer.from(dealIdBytes))),
  );
  if (!rpc.Api.isSimulationSuccess(getDealSim) || !getDealSim.result) {
    throw new Error(
      `get_deal simulation failed: ${rpc.Api.isSimulationError(getDealSim) ? getDealSim.error : 'no result'}`,
    );
  }
  const deal = scValToNative(getDealSim.result.retval) as {
    status: number | bigint;
    delivered_hash?: Uint8Array | Buffer | null;
    amount: bigint | number | string;
  };
  const dealStatus = Number(deal.status);
  if (dealStatus !== DEAL_STATUS.Released) {
    throw new Error(`Expected deal.status === Released (3), got ${dealStatus}`);
  }
  if (!deal.delivered_hash) {
    throw new Error('Expected deal.delivered_hash to be present, got null/undefined');
  }
  const onChainDeliveredHashHex = bytesToHex(toUint8Array(deal.delivered_hash));
  if (onChainDeliveredHashHex !== originalHashHex) {
    throw new Error(
      `On-chain delivered_hash mismatch: on-chain=${onChainDeliveredHashHex}, expected=${originalHashHex}`,
    );
  }
  const deployedWasm = await rpcServer.getContractWasmByContractId(deployment.bellreleaseContractId);
  const deployedWasmHashHex = bytesToHex(await sha256(new Uint8Array(deployedWasm)));
  if (deployedWasmHashHex !== originalHashHex) {
    throw new Error(`Deployed wasm_hash ${deployedWasmHashHex} differs from the paid hash ${originalHashHex}`);
  }
  const contractIdHex = bytesToHex(StrKey.decodeContract(deployment.bellreleaseContractId));
  if (receipt.contract_id_hex !== contractIdHex) {
    throw new Error('Receipt canonical message is bound to another contract');
  }
  console.log(`      PASS — status=Released (3), delivered_hash = deployed wasm_hash = ${onChainDeliveredHashHex.slice(0, 16)}...`);

  // 4. Confirm releaseTxHash on Horizon & seller gain === 100 XLM
  console.log('[4/8] Confirming releaseTxHash on Horizon & verifying seller +100 XLM gain...');
  const txRecord = await horizon.transactions().transaction(proof.releaseTxHash).call();
  if (!txRecord.successful) {
    throw new Error(`Horizon reports releaseTxHash ${proof.releaseTxHash} was not successful`);
  }
  const expectedAmountStroops = BigInt(deployment.amountStroops);
  const sellerGainStroops =
    xlmToStroops(proof.sellerBalanceAfter) - xlmToStroops(proof.sellerBalanceBefore);
  if (sellerGainStroops !== expectedAmountStroops) {
    throw new Error(
      `Seller gain mismatch: got ${sellerGainStroops} stroops, expected ${expectedAmountStroops} stroops`,
    );
  }
  console.log(
    `      PASS — tx ${proof.releaseTxHash.slice(0, 16)}... confirmed on ledger ${txRecord.ledger_attr}; seller gained +${Number(sellerGainStroops) / 10_000_000} XLM.`,
  );

  // 5. Live simulation verify_delivery(deal_id, originalHash) -> PASS (CAP-87 ml_dsa_65_verify)
  console.log('[5/8] Simulating verify_delivery(deal_id, originalHash) on-chain (CAP-87 ML-DSA-65)...');
  const verifyOriginalSim = await simulateReadOnly(
    rpcServer,
    deployment.buyerPublicKey,
    networkPassphrase,
    contract.call(
      'verify_delivery',
      xdr.ScVal.scvBytes(Buffer.from(dealIdBytes)),
      xdr.ScVal.scvBytes(Buffer.from(originalHash)),
    ),
  );
  if (!rpc.Api.isSimulationSuccess(verifyOriginalSim)) {
    throw new Error(
      `Expected verify_delivery(originalHash) to PASS, but got: ${
        rpc.Api.isSimulationError(verifyOriginalSim) ? verifyOriginalSim.error : 'non-success'
      }`,
    );
  }
  console.log('      PASS — CAP-87 ml_dsa_65_verify succeeded natively on-chain for original file.');

  // 6. Live simulation verify_delivery(deal_id, tamperedHash) -> REJECTED by CAP-87 ml_dsa_65_verify
  console.log('[6/8] Simulating verify_delivery(deal_id, tamperedHash) -> expecting CAP-87 rejection...');
  const verifyTamperedSim = await simulateReadOnly(
    rpcServer,
    deployment.buyerPublicKey,
    networkPassphrase,
    contract.call(
      'verify_delivery',
      xdr.ScVal.scvBytes(Buffer.from(dealIdBytes)),
      xdr.ScVal.scvBytes(Buffer.from(tamperedHash)),
    ),
  );
  if (!rpc.Api.isSimulationError(verifyTamperedSim)) {
    throw new Error('Expected verify_delivery(tamperedHash) to be REJECTED, but it succeeded!');
  }
  const tamperedContractErr = extractContractErrorCode(verifyTamperedSim.error);
  if (tamperedContractErr !== null) {
    throw new Error(
      `Expected CAP-87 host panic (not Contract error #${tamperedContractErr}): ${verifyTamperedSim.error}`,
    );
  }
  console.log(`      PASS — 1-byte tampered file rejected by CAP-87 host panic: ${verifyTamperedSim.error}`);

  // 7. Live simulation replay release -> Error(Contract, #6) (InvalidState)
  console.log('[7/8] Simulating replay release -> expecting Error(Contract, #6) (InvalidState)...');
  const dummySig = new Uint8Array(ML_DSA_65_SIGNATURE_BYTES);
  const replaySim = await simulateReadOnly(
    rpcServer,
    deployment.buyerPublicKey,
    networkPassphrase,
    contract.call(
      'release',
      xdr.ScVal.scvBytes(Buffer.from(dealIdBytes)),
      xdr.ScVal.scvBytes(Buffer.from(originalHash)),
      xdr.ScVal.scvBytes(Buffer.from(dummySig)),
    ),
  );
  if (!rpc.Api.isSimulationError(replaySim)) {
    throw new Error('Expected replay release to FAIL with Error(Contract, #6), but it succeeded!');
  }
  const replayErrCode = extractContractErrorCode(replaySim.error);
  if (replayErrCode !== 6) {
    throw new Error(`Expected Error(Contract, #6) (InvalidState), got: ${replaySim.error}`);
  }
  console.log(`      PASS — Replay rejected with Error(Contract, #6) (InvalidState).`);

  // 8. Disputed deal: get_deal() === Disputed (5) & claim() blocked with Error(Contract, #6)
  console.log('[8/8] Verifying disputed deal (contest CTX_REJECT -> Disputed blocks claim)...');
  const disputedDealIdBytes = hexToBytes(proof.disputedDealIdHex);
  const disputedDealSim = await simulateReadOnly(
    rpcServer,
    deployment.buyerPublicKey,
    networkPassphrase,
    contract.call('get_deal', xdr.ScVal.scvBytes(Buffer.from(disputedDealIdBytes))),
  );
  if (!rpc.Api.isSimulationSuccess(disputedDealSim) || !disputedDealSim.result) {
    throw new Error('get_deal(disputedDealId) simulation failed');
  }
  const disputedDeal = scValToNative(disputedDealSim.result.retval) as { status: number };
  if (Number(disputedDeal.status) !== DEAL_STATUS.Disputed) {
    throw new Error(`Expected Disputed (5), got status=${String(disputedDeal.status)}`);
  }
  const disputedClaimSim = await simulateReadOnly(
    rpcServer,
    deployment.buyerPublicKey,
    networkPassphrase,
    contract.call('claim', xdr.ScVal.scvBytes(Buffer.from(disputedDealIdBytes))),
  );
  if (!rpc.Api.isSimulationError(disputedClaimSim) || extractContractErrorCode(disputedClaimSim.error) !== 6) {
    throw new Error(`Expected claim on Disputed deal to fail with #6`);
  }
  console.log(`      PASS — Disputed (5) verified on-chain (tx ${proof.contestTxHash.slice(0, 16)}...) & claim() blocked (#6).`);

  console.log('=== ALL 8 CHECKS PASSED ===');
}

main().catch((err) => {
  console.error('verify-demo failed:', err);
  process.exitCode = 1;
});
