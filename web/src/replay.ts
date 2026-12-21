// Prototype C's recorded testnet run, as the proof view tells it: sale A (the story, paid after its
// original deadline thanks to the reservation) and sale B (separate: expired, refunded, key never shown).
// Everything comes from prototype-c/deployments/testnet.json; nothing here signs or sends a transaction.
import reportJson from '../../prototype-c/deployments/testnet.json';

interface RecordedTx {
  label: string;
  hash: string;
  explorer: string;
  status: string;
  ledger: number;
  feeChargedStroops: string | number;
}

interface Refusal {
  label: string;
  ok: boolean;
  contractError?: number;
  error: string;
  latestLedger: number;
  kind: string;
}

export interface Report {
  date: string;
  network: { passphrase: string; protocolVersion: number };
  contract: { id: string; explorer: string; wasmSha256: string; revealWindowLedgers: number };
  deals: {
    A: {
      amountStroops: string;
      claimDeadlineLedger: number;
      fund: RecordedTx;
      lock: RecordedTx;
      revealDeadlineLedger: number;
      preReveal: { ledgersOfMargin: number; secretAInAnyRequestSoFar: number };
      claimAttempts: RecordedTx[];
      decryption: { bytes: number; identicalRgb: boolean; rebuiltPngSha256: string; originalPngSha256: string; otherAgencyKeyFails: boolean };
    };
    B: { amountStroops: string; claimDeadlineLedger: number; fund: RecordedTx; wrongKeyClaim: RecordedTx; refund: RecordedTx; finalState: string };
  };
  refusals: Refusal[];
  disclosure: {
    dealB: { requestsContainingKey: number; includedTxContainingKey: unknown[]; eventsContainingKey: unknown[]; scannedRequests: number; scannedIncludedTx: number; scannedEvents: number };
  };
}

export const report = reportJson as unknown as Report;

export type StepStatus = 'SUCCESS' | 'FAILED' | 'REFUSED_IN_SIMULATION';

export interface ReplayStep {
  key: string;
  label: string;
  /** What the step means in the story. */
  story: string;
  ledger: number;
  status: StepStatus;
  hash?: string;
  href: string;
  detail: string;
}

const STROOPS_PER_XLM = 10_000_000n;
const xlm = (stroops: string): string => {
  const v = BigInt(stroops);
  const whole = v / STROOPS_PER_XLM;
  const frac = (v % STROOPS_PER_XLM).toString().padStart(7, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
};

const txStep = (key: string, story: string, tx: RecordedTx, detail: string): ReplayStep => ({
  key,
  label: tx.label,
  story,
  ledger: tx.ledger,
  status: tx.status === 'SUCCESS' ? 'SUCCESS' : 'FAILED',
  hash: tx.hash,
  href: `https://stellar.expert/explorer/testnet/tx/${tx.hash}`,
  detail,
});

function buildSaleA(r: Report) {
  const A = r.deals.A;
  const claim = A.claimAttempts.at(-1)!;
  const refused = r.refusals.find((x) => /refunds A after the claim deadline/.test(x.label));
  return {
    amountXlm: xlm(A.amountStroops),
    claimDeadline: A.claimDeadlineLedger,
    revealDeadline: A.revealDeadlineLedger,
    margin: A.preReveal.ledgersOfMargin,
    decryption: A.decryption,
    steps: [
      txStep('fund', 'The agency checks the proof and locks the price', A.fund, `Funds ${xlm(A.amountStroops)} XLM. The contract verifies the Groth16 proof before taking the money.`),
      txStep('lock', 'Amara reserves the payment, secret kept', A.lock, `lock_claim carries no secret. Refunds pause until ledger ${A.revealDeadlineLedger}.`),
      {
        key: 'refundRefused',
        label: refused?.label ?? 'agency refunds A after the claim deadline while locked',
        story: 'The deadline passes; a refund is refused',
        ledger: refused?.latestLedger ?? A.claimDeadlineLedger + 1,
        status: 'REFUSED_IN_SIMULATION' as const,
        href: '#c-limits',
        detail: `Simulated, not sent: ${refused?.error ?? 'ClaimWindowOpen'} (ClaimWindowOpen). Original deadline was ledger ${A.claimDeadlineLedger}.`,
      },
      txStep('claim', 'Amara releases the key: paid, photo decrypted', claim, 'One transaction pays Amara and publishes the release key. Only the agency’s key turns it into the photo.'),
    ] satisfies ReplayStep[],
  };
}

function buildSaleB(r: Report) {
  const B = r.deals.B;
  const d = r.disclosure.dealB;
  return {
    amountXlm: xlm(B.amountStroops),
    claimDeadline: B.claimDeadlineLedger,
    keyDisclosures: d.requestsContainingKey + d.includedTxContainingKey.length + d.eventsContainingKey.length,
    scanned: { requests: d.scannedRequests, transactions: d.scannedIncludedTx, events: d.scannedEvents },
    steps: [
      txStep('fund', 'Price locked', B.fund, `Funds ${xlm(B.amountStroops)} XLM.`),
      txStep('wrongKey', 'A third party tries a wrong key', B.wrongKeyClaim, 'Included and failed, as expected; the escrow did not move.'),
      txStep('refund', 'Never reserved: the agency is refunded', B.refund, `After the deadline, ledger ${B.claimDeadlineLedger}.`),
    ] satisfies ReplayStep[],
  };
}

export const saleA = buildSaleA(report);
export const saleB = buildSaleB(report);

export interface Check {
  name: string;
  ok: boolean;
}

/** What the recorded run must show; recomputed from the report, so a tampered file fails here. */
export function replayChecks(r: Report): Check[] {
  const A = r.deals.A;
  const B = r.deals.B;
  const claim = A.claimAttempts.at(-1);
  const refused = r.refusals.find((x) => /refunds A after the claim deadline/.test(x.label));
  const d = r.disclosure.dealB;
  return [
    { name: 'Testnet, protocol 30', ok: r.network.passphrase === 'Test SDF Network ; September 2015' && r.network.protocolVersion === 30 },
    { name: 'Sale A: price locked, then reserved before the original deadline', ok: A.fund.status === 'SUCCESS' && A.lock.status === 'SUCCESS' && A.fund.ledger <= A.lock.ledger && A.lock.ledger <= A.claimDeadlineLedger },
    { name: 'Sale A: refund window frozen for the fixed reveal window', ok: A.revealDeadlineLedger === A.lock.ledger + r.contract.revealWindowLedgers },
    { name: 'Sale A: refund refused after the original deadline, while reserved', ok: !!refused && !refused.ok && refused.contractError === 13 && refused.latestLedger > A.claimDeadlineLedger && refused.latestLedger <= A.revealDeadlineLedger },
    { name: 'Sale A: paid after the original deadline, inside the reveal window', ok: !!claim && claim.status === 'SUCCESS' && claim.ledger > A.claimDeadlineLedger && claim.ledger <= A.revealDeadlineLedger },
    { name: 'Sale A: secret absent from every request before the decision to reveal', ok: A.preReveal.secretAInAnyRequestSoFar === 0 },
    { name: 'Sale A: decrypted photo identical to the original file', ok: A.decryption.identicalRgb && A.decryption.rebuiltPngSha256 === A.decryption.originalPngSha256 && A.decryption.otherAgencyKeyFails },
    { name: 'Sale B: wrong-key claim failed, refunded after its deadline', ok: B.wrongKeyClaim.status === 'FAILED' && B.refund.status === 'SUCCESS' && B.refund.ledger > B.claimDeadlineLedger && B.finalState === 'Refunded' },
    { name: 'Sale B: key never disclosed', ok: d.requestsContainingKey === 0 && d.includedTxContainingKey.length === 0 && d.eventsContainingKey.length === 0 },
  ];
}

/** A live Horizon read agrees with a recorded transaction when status and ledger both match. */
export function liveVerdict(step: ReplayStep, live: { successful: boolean; ledger: number }): 'match' | 'mismatch' {
  const expected = step.status === 'SUCCESS';
  return live.successful === expected && live.ledger === step.ledger ? 'match' : 'mismatch';
}
