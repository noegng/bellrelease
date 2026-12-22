import reportJson from '../../prototype-c/deployments/hd-testnet.json';
import { findReceiptProblem, type ExpectedCall, type HorizonOperation } from '../../prototype-c/src/hd/receipt';

export const report = reportJson;
type Report = typeof report;
type RecordedTx = Pick<Report['deals']['A']['fund'], 'hash' | 'label' | 'ledger' | 'status'>;

export type StepStatus = 'SUCCESS' | 'FAILED' | 'REFUSED_IN_SIMULATION';

export interface ReplayStep {
  key: string;
  label: string;
  /** What the step means in the story. */
  story: string;
  ledger: number;
  status: StepStatus;
  hash?: string;
  /** What the transaction must have done, for the live read. Absent on simulated steps. */
  call?: ExpectedCall;
  href: string;
  detail: string;
}

export type RecordedStep = ReplayStep & { hash: string; call: ExpectedCall };

const STROOPS_PER_XLM = 10_000_000n;
const fmt = (n: number): string => n.toLocaleString('en-US');
const xlm = (stroops: string): string => {
  const v = BigInt(stroops);
  const whole = v / STROOPS_PER_XLM;
  const frac = (v % STROOPS_PER_XLM).toString().padStart(7, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
};

const txStep = (key: string, story: string, tx: RecordedTx, call: ExpectedCall, detail: string): RecordedStep => ({
  key,
  call,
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
  const { amara, agency } = r.accounts;
  const contract = r.contract.id;
  const stroops = A.amountStroops;
  const claim = A.claim;
  const refused = r.refusals.find((x) => /refunds A before the deadline/.test(x.label));
  return {
    amountXlm: xlm(A.amountStroops),
    claimDeadline: A.claimDeadlineLedger,
    revealDeadline: A.revealDeadlineLedger,
    margin: A.revealDeadlineLedger - claim.ledger,
    decryption: A.decryption,
    steps: [
      txStep('fund', 'Agency checks all 225 proofs & locks price', A.fund, { contract, fn: 'fund_hd', dealId: 1, transfer: { from: agency, to: contract, stroops } }, `Locks ${xlm(A.amountStroops)} test XLM against the offer the buyer verified locally.`),
      txStep('lock', 'BellRelease blocks refunds (key kept private)', A.lock, { contract, fn: 'lock_claim', dealId: 1 }, `No secret sent. Refunds stay paused until ledger ${fmt(A.revealDeadlineLedger)}.`),
      {
        key: 'refundRefused',
        label: refused?.label ?? 'agency refunds A before the deadline while locked',
        story: 'Refund attempt blocked',
        ledger: refused?.latestLedger ?? A.lock.ledger,
        status: 'REFUSED_IN_SIMULATION' as const,
        href: '#c-limits',
        detail: `The agency tried to refund before the deadline. The contract refused in simulation.`,
      },
      txStep('claim', 'Amara paid · agency decrypts photo', claim, { contract, fn: 'claim', dealId: 1, transfer: { from: contract, to: amara, stroops } }, 'One transaction pays Amara and reveals the release key; only the agency can decrypt.'),
    ] as ReplayStep[],
  };
}

function buildSaleB(r: Report) {
  const B = r.deals.B;
  const d = r.disclosure.dealB;
  const { agency } = r.accounts;
  const contract = r.contract.id;
  const stroops = B.amountStroops;
  return {
    amountXlm: xlm(B.amountStroops),
    claimDeadline: B.claimDeadlineLedger,
    keyDisclosures: d.requestsContainingKey + d.includedTxContainingKey.length + d.eventsContainingKey.length,
    scanned: { requests: d.scannedRequests, transactions: d.scannedIncludedTx, events: d.scannedEvents },
    steps: [
      txStep('fund', 'Price locked', B.fund, { contract, fn: 'fund_hd', dealId: 2, transfer: { from: agency, to: contract, stroops } }, `Locks ${xlm(B.amountStroops)} test XLM.`),
      txStep('refund', 'Never reserved: the agency is refunded', B.refund, { contract, fn: 'refund', dealId: 2, transfer: { from: contract, to: agency, stroops } }, `After the deadline, ledger ${fmt(B.claimDeadlineLedger)}.`),
    ] as ReplayStep[],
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
  const claim = A.claim;
  const refused = r.refusals.find((x) => /refunds A before the deadline/.test(x.label));
  const d = r.disclosure.dealB;
  return [
    { name: 'Testnet, protocol 30', ok: r.network.passphrase === 'Test SDF Network ; September 2015' && r.network.protocolVersion === 30 },
    { name: 'Sale A: price locked, then reserved before the original deadline', ok: A.fund.status === 'SUCCESS' && A.lock.status === 'SUCCESS' && A.fund.ledger <= A.lock.ledger && A.lock.ledger <= A.claimDeadlineLedger },
    { name: 'Sale A: refund window frozen for the fixed reveal window', ok: A.revealDeadlineLedger === A.lock.ledger + r.contract.revealWindowLedgers },
    { name: 'Sale A: refund refused during the pause', ok: !!refused && !refused.ok && refused.contractError === 13 && refused.latestLedger >= A.lock.ledger && refused.latestLedger < A.claimDeadlineLedger && refused.latestLedger <= A.revealDeadlineLedger },
    { name: 'Sale A: paid before the original deadline, inside the reveal window', ok: !!claim && claim.status === 'SUCCESS' && claim.ledger >= A.lock.ledger && claim.ledger < A.claimDeadlineLedger && claim.ledger <= A.revealDeadlineLedger },
    { name: 'Sale A: secret absent from every request before the decision to reveal', ok: A.preReveal.secretAInAnyRequestSoFar === 0 },
    { name: 'Sale A: Full HD pixels identical to the original', ok: A.decryption.identicalRgb && A.decryption.bytes === 1920 * 1080 * 3 && A.decryption.rgbSha256 === r.photo.rgbSha256 && A.decryption.rgbSha256 === A.decryption.originalRgbSha256 && A.decryption.otherAgencyKeyFails },
    { name: 'Sale A: wrong key refused in simulation', ok: r.refusals.some(x => x.label === 'claim A with a wrong key' && !x.ok && x.contractError === 12) },
    { name: 'Sale B: refunded after its deadline', ok: B.fund.status === 'SUCCESS' && B.refund.status === 'SUCCESS' && B.refund.ledger > B.claimDeadlineLedger && B.finalState === 'Refunded' },
    { name: 'Sale B: key never disclosed', ok: d.requestsContainingKey === 0 && d.includedTxContainingKey.length === 0 && d.eventsContainingKey.length === 0 },
  ];
}

/** A live read agrees with the record when status, ledger, contract call, deal and payment all match. */
export function liveVerdict(step: RecordedStep, live: { successful: boolean; ledger: number }, operations: readonly HorizonOperation[]): 'match' | 'mismatch' {
  const settled = live.successful === (step.status === 'SUCCESS') && live.ledger === step.ledger;
  return settled && findReceiptProblem(operations, step.call) === undefined ? 'match' : 'mismatch';
}
