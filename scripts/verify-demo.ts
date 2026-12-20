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
import { renderPhoto, retouchedPhoto } from './lib/photo.js';
import { encodePng } from './lib/png.js';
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

const TOTAL = 10;
let step = 0;
function check(title: string): void {
  step += 1;
  console.log(`[${step}/${TOTAL}] ${title}`);
}
const pass = (detail: string): void => console.log(`      PASS — ${detail}`);
const bytesArg = (bytes: Uint8Array): xdr.ScVal => xdr.ScVal.scvBytes(Buffer.from(bytes));
const simError = (sim: rpc.Api.SimulateTransactionResponse): string | null =>
  rpc.Api.isSimulationError(sim) ? sim.error : null;

/** Fails unless the simulation was refused inside CAP-87 (a host error, not a contract error). */
function expectCap87(sim: rpc.Api.SimulateTransactionResponse, label: string): string {
  const error = simError(sim);
  if (error === null) throw new Error(`${label}: expected a CAP-87 rejection, but it succeeded`);
  if (extractContractErrorCode(error) !== null) throw new Error(`${label}: expected a CAP-87 host error, got ${error}`);
  return error.split('\n')[0] ?? error;
}

function expectContractError(sim: rpc.Api.SimulateTransactionResponse, code: number, label: string): void {
  const error = simError(sim);
  if (error === null || extractContractErrorCode(error) !== code) {
    throw new Error(`${label}: expected Error(Contract, #${code}), got ${error ?? 'success'}`);
  }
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
  const fixture = async (name: string): Promise<Uint8Array> =>
    new Uint8Array(await readFile(resolve(REPO_ROOT, 'fixtures', name)));

  check('Checking deployments/*.json for secret leaks...');
  const files = (await readdir(deploymentsDir)).filter((f) => f.endsWith('.json'));
  if (!files.includes('testnet.json') || !files.includes('testnet-proof.json')) {
    throw new Error(`Missing required deployment artifacts in ${deploymentsDir} (found: ${files.join(', ')})`);
  }
  for (const file of files) {
    const raw = await readFile(resolve(deploymentsDir, file), 'utf8');
    assertNoSecretLeaks(raw, `deployments/${file} (raw)`);
    assertNoSecretLeaks(JSON.parse(raw), `deployments/${file} (json)`);
  }
  const deployment = JSON.parse(await readFile(resolve(deploymentsDir, 'testnet.json'), 'utf8')) as TestnetDeployment;
  const proof = JSON.parse(await readFile(resolve(deploymentsDir, 'testnet-proof.json'), 'utf8')) as TestnetProof;
  pass(`${files.length} deployment file(s) clean (0 secrets).`);

  check('Rebuilding Amara’s photo from code, hashing it, checking the offline FIPS 204 receipt...');
  const originalBytes = await fixture(proof.originalFileName);
  const tamperedBytes = await fixture(proof.tamperedFileName);
  const rebuilt = [renderPhoto(), retouchedPhoto()].map((p) => bytesToHex(encodePng(p.width, p.height, p.rgb)));
  if (rebuilt[0] !== bytesToHex(originalBytes) || rebuilt[1] !== bytesToHex(tamperedBytes)) {
    throw new Error('fixtures/*.png differ from scripts/lib/photo.ts: run pnpm photo');
  }
  const originalHash = await sha256(originalBytes);
  const tamperedHash = await sha256(tamperedBytes);
  const originalHashHex = bytesToHex(originalHash);
  if (originalHashHex !== proof.originalFileHashHex || bytesToHex(tamperedHash) !== proof.tamperedFileHashHex) {
    throw new Error('Photo SHA-256 digests differ from the proof');
  }
  const receipt = receiptFromProof(deployment, proof);
  if (receipt.deal_id !== proof.dealIdHex || receipt.file_hash !== originalHashHex) {
    throw new Error('Receipt canonical message does not bind deal_id || file_hash');
  }
  if (!(await verifyPortableReceipt(receipt))) {
    throw new Error('Portable receipt signatures do not verify offline (FIPS 204)');
  }
  const contractIdHex = bytesToHex(StrKey.decodeContract(deployment.bellreleaseContractId));
  if (receipt.contract_id_hex !== contractIdHex) {
    throw new Error('Receipt canonical message is bound to another contract');
  }
  pass(`PNGs rebuilt byte for byte; digests match the proof; receipt verifies offline (2 ML-DSA-65 sigs).`);

  const rpcUrl = process.env.STELLAR_RPC_URL ?? deployment.rpcUrl;
  const horizonUrl = process.env.STELLAR_HORIZON_URL ?? deployment.horizonUrl;
  const networkPassphrase = process.env.STELLAR_NETWORK_PASSPHRASE ?? deployment.networkPassphrase;
  const rpcServer = new rpc.Server(rpcUrl);
  const horizon = new Horizon.Server(horizonUrl);
  const contract = new Contract(deployment.bellreleaseContractId);
  const dealId = hexToBytes(deployment.dealIdHex);
  const simulate = (method: string, ...args: xdr.ScVal[]) =>
    simulateReadOnly(rpcServer, deployment.buyerPublicKey, networkPassphrase, contract.call(method, ...args));

  async function getDeal(idHex: string) {
    const sim = await simulate('get_deal', bytesArg(hexToBytes(idHex)));
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
      throw new Error(`get_deal(${idHex.slice(0, 8)}…) failed: ${simError(sim) ?? 'no result'}`);
    }
    const deal = scValToNative(sim.result.retval) as { status: number | bigint; delivered_hash?: Uint8Array | null };
    return {
      status: Number(deal.status),
      deliveredHashHex: deal.delivered_hash ? bytesToHex(toUint8Array(deal.delivered_hash)) : null,
    };
  }

  check('get_deal(deal A): Released, and delivered_hash = sha256(amara-original.png)...');
  const dealA = await getDeal(deployment.dealIdHex);
  if (dealA.status !== DEAL_STATUS.Released) throw new Error(`Expected Released (3), got ${dealA.status}`);
  if (dealA.deliveredHashHex !== originalHashHex) {
    throw new Error(`On-chain delivered_hash ${dealA.deliveredHashHex ?? 'missing'} ≠ original photo`);
  }
  pass(`status=Released (3), delivered_hash = ${originalHashHex.slice(0, 16)}...`);

  check('release tx on Horizon: escrow −100 XLM, Amara +100 XLM, submitted by Amara (agency signed nothing)...');
  const txRecord = await horizon.transactions().transaction(proof.releaseTxHash).call();
  if (!txRecord.successful) throw new Error(`release tx ${proof.releaseTxHash} was not successful`);
  if (txRecord.source_account !== deployment.sellerPublicKey) {
    throw new Error(`release was submitted by ${txRecord.source_account}, expected Amara`);
  }
  const effects = (await horizon.effects().forTransaction(proof.releaseTxHash).limit(50).call()).records as unknown as {
    type: string;
    account?: string;
    contract?: string;
    asset_type?: string;
    amount?: string;
  }[];
  const moved = (type: string, who: (e: (typeof effects)[number]) => boolean): bigint =>
    effects
      .filter((e) => e.type === type && e.asset_type === 'native' && who(e))
      .reduce((sum, e) => sum + xlmToStroops(e.amount ?? '0'), 0n);
  const amount = BigInt(deployment.amountStroops);
  const credited = moved('account_credited', (e) => e.account === deployment.sellerPublicKey);
  const debited = moved('contract_debited', (e) => e.contract === deployment.bellreleaseContractId);
  if (credited !== amount || debited !== amount) {
    throw new Error(`Expected ${amount} stroops moved, got escrow −${debited}, Amara +${credited}`);
  }
  pass(`ledger ${txRecord.ledger_attr}; escrow −100 XLM; Amara +100 XLM.`);

  check('Live verify_delivery(deal A, original photo) passes CAP-87 ml_dsa_65_verify...');
  const verifyOriginal = await simulate('verify_delivery', bytesArg(dealId), bytesArg(originalHash));
  if (!rpc.Api.isSimulationSuccess(verifyOriginal)) {
    throw new Error(`verify_delivery(original) failed: ${simError(verifyOriginal) ?? 'non-success'}`);
  }
  pass('ml_dsa_65_verify accepted the original photo on-chain.');

  check('Live verify_delivery(deal A, retouched photo) is rejected inside CAP-87...');
  pass(`retouched photo rejected: ${expectCap87(await simulate('verify_delivery', bytesArg(dealId), bytesArg(tamperedHash)), 'verify_delivery(retouched)')}`);

  check('Pending deal C: deliver(retouched, Amara’s seal) rejected in CAP-87; deliver(original) passes...');
  const pendingId = bytesArg(hexToBytes(proof.pendingDealIdHex));
  const pendingSig = bytesArg(hexToBytes(proof.pendingDeliverSigHex));
  const pendingTampered = expectCap87(
    await simulate('deliver', pendingId, bytesArg(tamperedHash), pendingSig),
    'deliver(retouched) on deal C',
  );
  const pendingOriginal = await simulate('deliver', pendingId, bytesArg(originalHash), pendingSig);
  if (!rpc.Api.isSimulationSuccess(pendingOriginal)) {
    throw new Error(`deliver(original) on deal C should pass in simulation: ${simError(pendingOriginal) ?? 'non-success'}`);
  }
  pass(`retouched: ${pendingTampered}; original: accepted (simulation only, nothing submitted).`);

  check('Live simulation of a replayed release on deal A -> Error(Contract, #6)...');
  expectContractError(
    await simulate('release', bytesArg(dealId), bytesArg(originalHash), bytesArg(new Uint8Array(ML_DSA_65_SIGNATURE_BYTES))),
    6,
    'replay release',
  );
  pass('Replay rejected with Error(Contract, #6) (InvalidState).');

  check('Disputed deal B: the agency’s contest (reject:v1) froze it; claim() blocked...');
  const dealB = await getDeal(proof.disputedDealIdHex);
  if (dealB.status !== DEAL_STATUS.Disputed) throw new Error(`Expected Disputed (5), got ${dealB.status}`);
  expectContractError(await simulate('claim', bytesArg(hexToBytes(proof.disputedDealIdHex))), 6, 'claim on deal B');
  pass(`Disputed (5) (tx ${proof.contestTxHash.slice(0, 16)}...) & claim() blocked (#6).`);

  check('Any file, including a Soroban Wasm: deal D pins the deployed contract’s own wasm_hash...');
  const wasm = await fixture(proof.wasmFileName);
  const wasmTampered = await fixture(proof.wasmTamperedFileName);
  if (countByteDiffs(wasm, wasmTampered) !== 1) throw new Error('Wasm fixtures must differ by exactly 1 byte');
  const wasmHash = await sha256(wasm);
  const wasmTamperedHash = await sha256(wasmTampered);
  const deployedWasmHashHex = bytesToHex(
    await sha256(new Uint8Array(await rpcServer.getContractWasmByContractId(deployment.bellreleaseContractId))),
  );
  const dealD = await getDeal(proof.wasmDealIdHex);
  if (dealD.deliveredHashHex !== bytesToHex(wasmHash) || deployedWasmHashHex !== dealD.deliveredHashHex) {
    throw new Error('Deal D delivered_hash, the Wasm fixture and the deployed wasm_hash disagree');
  }
  const wasmDealId = bytesArg(hexToBytes(proof.wasmDealIdHex));
  if (!rpc.Api.isSimulationSuccess(await simulate('verify_delivery', wasmDealId, bytesArg(wasmHash)))) {
    throw new Error('verify_delivery(deal D, shipped Wasm) failed');
  }
  const wasmRejected = expectCap87(
    await simulate('verify_delivery', wasmDealId, bytesArg(wasmTamperedHash)),
    'verify_delivery(1-byte tampered Wasm)',
  );
  pass(`delivered_hash = deployed wasm_hash = ${deployedWasmHashHex.slice(0, 16)}...; 1-byte tampered Wasm: ${wasmRejected}`);

  console.log(`=== ALL ${TOTAL} CHECKS PASSED ===`);
}

main().catch((err) => {
  console.error('verify-demo failed:', err);
  process.exitCode = 1;
});
