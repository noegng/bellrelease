// The ten checks of `pnpm verify` (scripts/verify-demo.ts), run from the browser.
import originalUrl from '../../fixtures/amara-original.png?url';
import retouchedUrl from '../../fixtures/amara-retouched.png?url';
import wasmUrl from '../../fixtures/shipped-contract.wasm?url';
import wasmTamperedUrl from '../../fixtures/shipped-contract-tampered.wasm?url';
import { renderPhoto, retouchedPhoto } from '../../scripts/lib/photo';
import { encodePng } from '../../scripts/lib/png';
import {
  DEAL_STATUS,
  bytesToHex,
  countByteDiffs,
  extractContractErrorCode,
  findSecretLeaks,
  receiptFromProof,
  sha256,
  verifyPortableReceipt,
} from '../../scripts/lib/pq-core';
import {
  NetworkError,
  deployment,
  describeError,
  formatXlm,
  horizonTransaction,
  proof,
  readDeal,
  readExecutable,
  releaseTransfer,
  simulateDisputedClaim,
  simulatePendingDeliver,
  simulateReplayRelease,
  simulateVerifyDelivery,
  type Simulation,
} from './stellar';

export interface Fixture {
  name: string;
  bytes: Uint8Array;
}

export const fixtureUrls = { original: originalUrl, retouched: retouchedUrl };

async function loadFixture(name: string, url: string): Promise<Fixture> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Could not load ${name} (HTTP ${response.status})`);
  }
  return { name, bytes: new Uint8Array(await response.arrayBuffer()) };
}

/** Amara's photo (the paid file) and the reference retouch (rescuer erased). */
export const fixtures: Promise<{ original: Fixture; retouched: Fixture }> = Promise.all([
  loadFixture(proof.originalFileName, originalUrl),
  loadFixture(proof.tamperedFileName, retouchedUrl),
]).then(([original, retouched]) => ({ original, retouched }));

const REPLAY_ERROR_CODE = 6; // InvalidState
export const AMOUNT_STROOPS = BigInt(deployment.amountStroops);

export const CHECK_NAMES = [
  'Zero secrets in deployment artifacts',
  'Photo rebuilt from code byte for byte, SHA-256 match & offline FIPS 204 receipt',
  'get_deal live: Released & delivered_hash = sha256(amara-original.png)',
  'release tx on Horizon: escrow −100 XLM, Amara +100 XLM, submitted by Amara',
  'Live CAP-87 verify_delivery(original photo) passes ml_dsa_65_verify',
  'Live CAP-87 verify_delivery(retouched photo) rejected (Error(Crypto, InvalidInput))',
  'Pending deal: live deliver(retouched, Amara’s seal) rejected in CAP-87; original passes',
  'Live simulation of replayed release rejected (Error(Contract, #6))',
  'Disputed deal: agency contest() (reject:v1) blocks claim() with Error(Contract, #6)',
  'Any file, including a Soroban Wasm: deal pins the deployed contract’s wasm_hash',
] as const;

export type CheckOutcome =
  | { status: 'pass'; detail: string }
  | { status: 'fail'; detail: string; network: boolean };

async function outcome(fn: () => Promise<string>): Promise<CheckOutcome> {
  try {
    return { status: 'pass', detail: await fn() };
  } catch (err) {
    return {
      status: 'fail',
      detail: err instanceof Error ? err.message : String(err),
      network: err instanceof NetworkError,
    };
  }
}

const simTail = (sim: Simulation): string => `ledger ${sim.latestLedger} · ${sim.latencyMs} ms`;

/** Throws unless the simulation failed inside CAP-87 (a host error, not a contract error). */
function expectCap87(sim: Simulation, what: string): string {
  if (sim.ok) {
    throw new Error(`${what} was accepted`);
  }
  if (extractContractErrorCode(sim.error) !== null) {
    throw new Error(`Expected a CAP-87 host error, got ${describeError(sim.error)}`);
  }
  return describeError(sim.error);
}

/** Runs every check concurrently; `onResult` fires as soon as each one settles. */
export async function runChecks(
  onResult: (index: number, result: CheckOutcome) => void,
): Promise<void> {
  const loaded = fixtures;
  const originalHash = loaded.then((f) => sha256(f.original.bytes));
  const retouchedHash = loaded.then((f) => sha256(f.retouched.bytes));

  const tasks: (() => Promise<string>)[] = [
    async () => {
      const leaks = [...findSecretLeaks(deployment), ...findSecretLeaks(proof)];
      if (leaks.length > 0) {
        throw new Error(leaks.join('; '));
      }
      return 'testnet.json + testnet-proof.json: 0 secret seeds, 0 ML-DSA secret keys';
    },
    async () => {
      const { original: o, retouched: r } = await loaded;
      const rebuilt = [renderPhoto(), retouchedPhoto()].map((p) => bytesToHex(encodePng(p.width, p.height, p.rgb)));
      if (rebuilt[0] !== bytesToHex(o.bytes) || rebuilt[1] !== bytesToHex(r.bytes)) {
        throw new Error('The PNG fixtures differ from the photo drawn by scripts/lib/photo.ts');
      }
      const [original, retouched] = (await Promise.all([originalHash, retouchedHash])).map(bytesToHex);
      if (original !== proof.originalFileHashHex || retouched !== proof.tamperedFileHashHex) {
        throw new Error(`SHA-256 mismatch: original ${original}, retouched ${retouched}`);
      }
      const receipt = receiptFromProof(deployment, proof);
      if (receipt.file_hash !== original || !(await verifyPortableReceipt(receipt))) {
        throw new Error('Portable receipt does not verify offline');
      }
      return `rebuilt in this tab · ${original.slice(0, 12)}… vs ${retouched.slice(0, 12)}… · receipt: 2 ML-DSA-65 sigs valid`;
    },
    async () => {
      const deal = await readDeal();
      if (deal.status !== DEAL_STATUS.Released) {
        throw new Error(`Expected status Released (3), got ${deal.status}`);
      }
      if (deal.deliveredHashHex !== proof.originalFileHashHex) {
        throw new Error(`delivered_hash ${deal.deliveredHashHex ?? 'missing'} ≠ original photo`);
      }
      return `Released (3) · delivered_hash = ${deal.deliveredHashHex.slice(0, 16)}… · ledger ${deal.latestLedger}`;
    },
    async () => {
      const [tx, transfer] = await Promise.all([
        horizonTransaction(proof.releaseTxHash),
        releaseTransfer(proof.releaseTxHash),
      ]);
      if (!tx.successful) {
        throw new Error(`release tx ${tx.hash} was not successful`);
      }
      if (tx.source_account !== deployment.sellerPublicKey) {
        throw new Error(`release was submitted by ${tx.source_account}, expected Amara`);
      }
      if (transfer.sellerCredited !== AMOUNT_STROOPS || transfer.contractDebited !== AMOUNT_STROOPS) {
        throw new Error(
          `Escrow −${formatXlm(transfer.contractDebited)} XLM, Amara +${formatXlm(transfer.sellerCredited)} XLM, expected ${formatXlm(AMOUNT_STROOPS)}`,
        );
      }
      return `ledger ${tx.ledger} · escrow −${formatXlm(transfer.contractDebited)} XLM · Amara +${formatXlm(transfer.sellerCredited)} XLM`;
    },
    async () => {
      const sim = await simulateVerifyDelivery(await originalHash);
      if (!sim.ok) {
        throw new Error(`Expected PASS, got ${describeError(sim.error)}`);
      }
      return `ml_dsa_65_verify PASS · ${simTail(sim)}`;
    },
    async () => {
      const sim = await simulateVerifyDelivery(await retouchedHash);
      return `BLOCKED · ${expectCap87(sim, 'Retouched photo')} · ${simTail(sim)}`;
    },
    async () => {
      const [retouched, original] = await Promise.all([
        simulatePendingDeliver(await retouchedHash),
        simulatePendingDeliver(await originalHash),
      ]);
      const refused = expectCap87(retouched, 'Retouched photo');
      if (!original.ok) {
        throw new Error(`deliver(original) should pass on the pending deal: ${describeError(original.error)}`);
      }
      return `retouched BLOCKED (${refused}) · original accepted · ${simTail(original)}`;
    },
    async () => {
      const sim = await simulateReplayRelease(await originalHash);
      if (sim.ok || extractContractErrorCode(sim.error) !== REPLAY_ERROR_CODE) {
        throw new Error(`Expected Error(Contract, #6), got ${sim.ok ? 'success' : describeError(sim.error)}`);
      }
      return `BLOCKED · ${describeError(sim.error)} · ${simTail(sim)}`;
    },
    async () => {
      const [disputed, claimSim] = await Promise.all([
        readDeal(proof.disputedDealIdHex),
        simulateDisputedClaim(proof.disputedDealIdHex),
      ]);
      if (disputed.status !== DEAL_STATUS.Disputed) {
        throw new Error(`Expected Disputed (5), got ${disputed.status}`);
      }
      if (claimSim.ok || extractContractErrorCode(claimSim.error) !== REPLAY_ERROR_CODE) {
        throw new Error(`Expected claim() blocked with #6, got ${claimSim.ok ? 'success' : describeError(claimSim.error)}`);
      }
      return `status = Disputed (5) · claim() BLOCKED (${describeError(claimSim.error)}) · ${simTail(claimSim)}`;
    },
    async () => {
      const [wasm, tampered] = await Promise.all([
        loadFixture(proof.wasmFileName, wasmUrl),
        loadFixture(proof.wasmTamperedFileName, wasmTamperedUrl),
      ]);
      if (countByteDiffs(wasm.bytes, tampered.bytes) !== 1) {
        throw new Error('The Wasm fixtures must differ by exactly 1 byte');
      }
      const [wasmHash, tamperedHash] = await Promise.all([sha256(wasm.bytes), sha256(tampered.bytes)]);
      const [deal, executable] = await Promise.all([
        readDeal(proof.wasmDealIdHex),
        readExecutable(deployment.bellreleaseContractId),
      ]);
      if (executable.kind !== 'wasm' || deal.deliveredHashHex !== executable.hashHex || executable.hashHex !== bytesToHex(wasmHash)) {
        throw new Error('Wasm deal delivered_hash, the Wasm fixture and the deployed wasm_hash disagree');
      }
      const [pass, fail] = await Promise.all([
        simulateVerifyDelivery(wasmHash, proof.wasmDealIdHex),
        simulateVerifyDelivery(tamperedHash, proof.wasmDealIdHex),
      ]);
      if (!pass.ok) {
        throw new Error(`verify_delivery(shipped Wasm) failed: ${describeError(pass.error)}`);
      }
      return `wasm_hash ${executable.hashHex.slice(0, 12)}… verified · 1-byte tampered Wasm BLOCKED (${expectCap87(fail, 'Tampered Wasm')})`;
    },
  ];

  await Promise.all(tasks.map(async (task, index) => onResult(index, await outcome(task))));
}
