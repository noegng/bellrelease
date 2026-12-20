// The eight checks of `pnpm verify` (scripts/verify-demo.ts), run from the browser.
import shippedUrl from '../../fixtures/shipped-contract.wasm?url';
import tamperedUrl from '../../fixtures/shipped-contract-tampered.wasm?url';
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
  simulateReplayRelease,
  simulateVerifyDelivery,
  xlmToStroops,
  type Simulation,
} from './stellar';

export interface Fixture {
  name: string;
  bytes: Uint8Array;
}

export const fixtureUrls = { original: shippedUrl, tampered: tamperedUrl };

async function loadFixture(name: string, url: string): Promise<Fixture> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Could not load ${name} (HTTP ${response.status})`);
  }
  return { name, bytes: new Uint8Array(await response.arrayBuffer()) };
}

/** The shipped Wasm (deployed on testnet) and its copy with 1 byte altered. */
export const fixtures: Promise<{ original: Fixture; tampered: Fixture }> = Promise.all([
  loadFixture(proof.originalFileName, shippedUrl),
  loadFixture(proof.tamperedFileName, tamperedUrl),
]).then(([original, tampered]) => ({ original, tampered }));

const REPLAY_ERROR_CODE = 6; // InvalidState
export const AMOUNT_STROOPS = BigInt(deployment.amountStroops);

export const CHECK_NAMES = [
  'Zero secrets in deployment artifacts',
  'Shipped Wasm vs 1-byte tampered copy, SHA-256 match & offline FIPS 204 receipt',
  'get_deal live: Released & delivered_hash = deployed contract wasm_hash',
  'release tx confirmed on Horizon & seller gained +100 XLM',
  'Live CAP-87 verify_delivery(original) passes ml_dsa_65_verify',
  'Live CAP-87 verify_delivery(1-byte tampered) rejected (Error(Crypto, InvalidInput))',
  'Live simulation of replayed release rejected (Error(Contract, #6))',
  'Live disputed deal: buyer contest() (CTX_REJECT) blocks claim() with Error(Contract, #6)',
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

/** Runs every check concurrently; `onResult` fires as soon as each one settles. */
export async function runChecks(
  onResult: (index: number, result: CheckOutcome) => void,
): Promise<void> {
  const loaded = fixtures;
  const originalHash = loaded.then((f) => sha256(f.original.bytes));
  const tamperedHash = loaded.then((f) => sha256(f.tampered.bytes));

  const tasks: (() => Promise<string>)[] = [
    async () => {
      const leaks = [...findSecretLeaks(deployment), ...findSecretLeaks(proof)];
      if (leaks.length > 0) {
        throw new Error(leaks.join('; '));
      }
      return 'testnet.json + testnet-proof.json: 0 secret seeds, 0 ML-DSA secret keys';
    },
    async () => {
      const { original: o, tampered: t } = await loaded;
      const diffs = countByteDiffs(o.bytes, t.bytes);
      if (diffs !== 1) {
        throw new Error(`Expected exactly 1 differing byte, got ${diffs}`);
      }
      const [original, tampered] = (await Promise.all([originalHash, tamperedHash])).map(bytesToHex);
      if (original !== proof.originalFileHashHex || tampered !== proof.tamperedFileHashHex) {
        throw new Error(`SHA-256 mismatch: original ${original}, tampered ${tampered}`);
      }
      const receipt = receiptFromProof(deployment, proof);
      if (receipt.wasm_hash !== original || !(await verifyPortableReceipt(receipt))) {
        throw new Error('Portable receipt does not verify offline');
      }
      return `1 byte differs · ${original.slice(0, 12)}… vs ${tampered.slice(0, 12)}… · receipt: 2 ML-DSA-65 sigs valid`;
    },
    async () => {
      const [deal, executable] = await Promise.all([readDeal(), readExecutable(deployment.bellreleaseContractId)]);
      if (deal.status !== DEAL_STATUS.Released) {
        throw new Error(`Expected status Released (3), got ${deal.status}`);
      }
      if (deal.deliveredHashHex !== proof.originalFileHashHex) {
        throw new Error(`delivered_hash ${deal.deliveredHashHex ?? 'missing'} ≠ original`);
      }
      if (executable.kind !== 'wasm' || executable.hashHex !== deal.deliveredHashHex) {
        throw new Error('Deployed contract wasm_hash differs from the paid hash');
      }
      return `Released (3) · delivered_hash = wasm_hash = ${deal.deliveredHashHex.slice(0, 16)}… · ledger ${deal.latestLedger}`;
    },
    async () => {
      const [tx, transfer] = await Promise.all([
        horizonTransaction(proof.releaseTxHash),
        releaseTransfer(proof.releaseTxHash),
      ]);
      if (!tx.successful) {
        throw new Error(`release tx ${tx.hash} was not successful`);
      }
      const recordedGain =
        xlmToStroops(proof.sellerBalanceAfter) - xlmToStroops(proof.sellerBalanceBefore);
      if (transfer.sellerCredited !== AMOUNT_STROOPS || recordedGain !== AMOUNT_STROOPS) {
        throw new Error(
          `Seller credited ${formatXlm(transfer.sellerCredited)} XLM (recorded ${formatXlm(recordedGain)}), expected ${formatXlm(AMOUNT_STROOPS)}`,
        );
      }
      return `ledger ${tx.ledger} · contract −${formatXlm(transfer.contractDebited)} XLM · seller +${formatXlm(transfer.sellerCredited)} XLM`;
    },
    async () => {
      const sim = await simulateVerifyDelivery(await originalHash);
      if (!sim.ok) {
        throw new Error(`Expected PASS, got ${describeError(sim.error)}`);
      }
      return `ml_dsa_65_verify PASS · ${simTail(sim)}`;
    },
    async () => {
      const sim = await simulateVerifyDelivery(await tamperedHash);
      if (sim.ok) {
        throw new Error('Tampered hash was accepted');
      }
      if (extractContractErrorCode(sim.error) !== null) {
        throw new Error(`Expected a CAP-87 host error, got ${describeError(sim.error)}`);
      }
      return `BLOCKED · ${describeError(sim.error)} · ${simTail(sim)}`;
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
  ];

  await Promise.all(tasks.map(async (task, index) => onResult(index, await outcome(task))));
}

