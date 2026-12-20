// The eight checks of `pnpm verify` (scripts/verify-demo.ts), run from the browser.
import originalText from '../../fixtures/deliverable-original.txt?raw';
import tamperedText from '../../fixtures/deliverable-tampered.txt?raw';
import {
  DEAL_STATUS,
  bytesToHex,
  countByteDiffs,
  extractContractErrorCode,
  findSecretLeaks,
  sha256,
} from '../../scripts/lib/pq-core';
import {
  NetworkError,
  deployment,
  describeError,
  formatXlm,
  horizonTransaction,
  proof,
  readContractBalance,
  readDeal,
  releaseTransfer,
  simulateDisputedClaim,
  simulateReplayRelease,
  simulateVerifyDelivery,
  xlmToStroops,
  type HorizonTx,
  type LiveDeal,
  type ReleaseTransfer,
  type Simulation,
} from './stellar';

const encoder = new TextEncoder();

export interface Fixture {
  name: string;
  bytes: Uint8Array;
}

export const fixtures: { original: Fixture; tampered: Fixture } = {
  original: { name: proof.originalFileName, bytes: encoder.encode(originalText) },
  tampered: { name: proof.tamperedFileName, bytes: encoder.encode(tamperedText) },
};

const REPLAY_ERROR_CODE = 6; // InvalidState
export const AMOUNT_STROOPS = BigInt(deployment.amountStroops);

export const CHECK_NAMES = [
  'Zero secrets in deployment artifacts',
  'Fixtures differ by strictly 1 byte & SHA-256 match',
  'get_deal(deal_id) live: status = Released & delivered_hash matches original',
  'release tx confirmed on Horizon & seller gained +100 XLM',
  'Live CAP-87 verify_delivery(original) passes ml_dsa_65_verify',
  'Live CAP-87 verify_delivery(1-byte tampered) rejected (Error(Crypto, InvalidInput))',
  'Live simulation of replayed release rejected (Error(Contract, #6))',
  'Live disputed deal: buyer contest() (CTX_REJECT) blocks claim() with Error(Contract, #6)',
] as const;

export type CheckOutcome =
  | { status: 'pass'; detail: string }
  | { status: 'fail'; detail: string; network: boolean };

/** Live facts gathered along the way, shown in the escrow panel. */
export interface LiveFacts {
  deal?: LiveDeal;
  contractBalance?: bigint;
  releaseTx?: HorizonTx;
  transfer?: ReleaseTransfer;
  verifyOriginal?: Simulation;
  verifyTampered?: Simulation;
}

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
  facts: LiveFacts,
  onResult: (index: number, result: CheckOutcome) => void,
): Promise<void> {
  const originalHash = sha256(fixtures.original.bytes);
  const tamperedHash = sha256(fixtures.tampered.bytes);

  const tasks: (() => Promise<string>)[] = [
    async () => {
      const leaks = [...findSecretLeaks(deployment), ...findSecretLeaks(proof)];
      if (leaks.length > 0) {
        throw new Error(leaks.join('; '));
      }
      return 'testnet.json + testnet-proof.json: 0 secret seeds, 0 ML-DSA secret keys';
    },
    async () => {
      const diffs = countByteDiffs(fixtures.original.bytes, fixtures.tampered.bytes);
      if (diffs !== 1) {
        throw new Error(`Expected exactly 1 differing byte, got ${diffs}`);
      }
      const [original, tampered] = (await Promise.all([originalHash, tamperedHash])).map(bytesToHex);
      if (original !== proof.originalFileHashHex || tampered !== proof.tamperedFileHashHex) {
        throw new Error(`SHA-256 mismatch: original ${original}, tampered ${tampered}`);
      }
      return `1 byte differs · ${original.slice(0, 12)}… vs ${tampered.slice(0, 12)}…`;
    },
    async () => {
      const deal = await readDeal();
      facts.deal = deal;
      if (deal.status !== DEAL_STATUS.Released) {
        throw new Error(`Expected status Released (3), got ${deal.status}`);
      }
      if (deal.deliveredHashHex !== proof.originalFileHashHex) {
        throw new Error(`delivered_hash ${deal.deliveredHashHex ?? 'missing'} ≠ original`);
      }
      return `status = Released (3) · delivered_hash = ${deal.deliveredHashHex.slice(0, 16)}… · ledger ${deal.latestLedger}`;
    },
    async () => {
      const [tx, transfer, balance] = await Promise.all([
        horizonTransaction(proof.releaseTxHash),
        releaseTransfer(proof.releaseTxHash),
        readContractBalance(),
      ]);
      Object.assign(facts, { releaseTx: tx, transfer, contractBalance: balance });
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
      facts.verifyOriginal = sim;
      if (!sim.ok) {
        throw new Error(`Expected PASS, got ${describeError(sim.error)}`);
      }
      return `ml_dsa_65_verify PASS · ${simTail(sim)}`;
    },
    async () => {
      const sim = await simulateVerifyDelivery(await tamperedHash);
      facts.verifyTampered = sim;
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

