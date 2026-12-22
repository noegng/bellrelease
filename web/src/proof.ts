// The proof view: sale A (the comic) and sale B (refunded), from the recorded run, with an on-demand
// re-read of every transaction from Horizon. Reads only; nothing is signed. Loaded on first visit.
import { COMPARE_B_LABEL, decryptionText, liveSummary, paymentText, VERIFY_A_LABEL, type LiveRead } from './participate';
import { replayChecks, report, saleA, saleB, type RecordedStep, type ReplayStep } from './hd-replay';
import { NetworkError, readLive } from './stellar';

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

const short = (v: string): string => `${v.slice(0, 8)}…${v.slice(-6)}`;
const fmt = (n: number): string => n.toLocaleString('en-US');

function tag(tone: 'pass' | 'fail' | 'wait' | 'idle', label: string): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = `tag ${tone}`;
  span.textContent = label;
  return span;
}

const STATUS_TAG: Record<ReplayStep['status'], [tone: 'pass' | 'fail' | 'idle', label: string]> = {
  SUCCESS: ['pass', 'RECORDED · SUCCESS'],
  FAILED: ['fail', 'RECORDED · FAILED'],
  REFUSED_IN_SIMULATION: ['idle', 'RECORDED · SIMULATED'],
};

const liveCells = new Map<RecordedStep, HTMLElement>();
const isRecorded = (s: ReplayStep): s is RecordedStep => s.hash !== undefined && s.call !== undefined;

function renderSteps(list: HTMLElement, steps: readonly ReplayStep[]): void {
  list.replaceChildren(
    ...steps.map((s) => {
      const li = document.createElement('li');
      const head = document.createElement('p');
      head.className = 'replay-head';
      const strong = document.createElement('strong');
      strong.textContent = s.story;
      head.append(tag(...STATUS_TAG[s.status]), ' ', strong);
      const detail = document.createElement('p');
      detail.className = 'replay-detail';
      detail.textContent = s.detail;
      const foot = document.createElement('p');
      foot.className = 'replay-foot';
      if (isRecorded(s)) {
        const a = document.createElement('a');
        a.href = s.href;
        a.target = '_blank';
        a.rel = 'noopener';
        a.className = 'mono';
        a.textContent = `${short(s.hash)} ↗`;
        const live = document.createElement('span');
        live.className = 'replay-live';
        live.textContent = 'Live: not checked yet';
        liveCells.set(s, live);
        foot.append(`Ledger ${fmt(s.ledger)} · `, a, ' · ', live);
      } else {
        foot.textContent = `Ledger ${fmt(s.ledger)} · simulated only (refused calls are never submitted).`;
      }
      li.append(head, detail, foot);
      return li;
    }),
  );
}

// The reader runs the final check: each press reads one sale's recorded transactions from Horizon now.
async function verify(sale: 'A' | 'B'): Promise<void> {
  const steps = (sale === 'A' ? saleA : saleB).steps;
  const button = el<HTMLButtonElement>(sale === 'A' ? 'c-verify-a' : 'c-verify-b');
  const note = el(sale === 'A' ? 'c-verify-a-note' : 'c-verify-b-note');
  button.disabled = true;
  note.replaceChildren(tag('wait', 'CHECKING'), ' Reading Horizon now…');
  const reads = await Promise.all(
    [...liveCells].filter(([s]) => steps.includes(s)).map(async ([s, cell]): Promise<LiveRead> => {
      cell.replaceChildren(tag('wait', 'CHECKING'));
      try {
        const verdict = await readLive(s);
        cell.replaceChildren(verdict === 'match' ? tag('pass', 'CONFIRMED LIVE') : tag('fail', 'DIFFERS LIVE'));
        return verdict;
      } catch (err) {
        cell.replaceChildren(tag('idle', 'UNREAD'), ` ${err instanceof NetworkError ? 'Horizon unreachable' : 'Not found'}`);
        return 'unread';
      }
    }),
  );
  const summary = liveSummary(sale, reads);
  note.replaceChildren(tag(summary.tone, summary.tone === 'pass' ? 'LIVE' : summary.tone === 'fail' ? 'DIFFERS' : 'UNREAD'), ` ${summary.text}`);
  button.disabled = false;
  button.textContent = sale === 'A' ? 'Check again' : 'Check Sale B again';
  if (sale === 'A') el<HTMLButtonElement>('c-verify-b').disabled = false;
  else el('c-b-panel').scrollIntoView({ block: 'nearest' });
}

function render(): void {
  const contract = el<HTMLAnchorElement>('c-contract');
  contract.href = report.contract.explorer;
  contract.textContent = `${short(report.contract.id)} ↗`;
  el('c-amount').textContent = saleA.amountXlm;
  el('c-date').textContent = new Date(report.date).toUTCString().replace(/:\d\d GMT$/, ' UTC');
  renderSteps(el('c-steps'), saleA.steps);
  el('c-timeline').textContent =
    `Deadline ledger ${fmt(saleA.claimDeadline)} · locked at ${fmt(saleA.steps[1]!.ledger)} (until ${fmt(saleA.revealDeadline)}) · paid at ${fmt(saleA.steps[3]!.ledger)}`;
  el('c-payment').textContent = paymentText();
  el('c-decrypt').textContent = decryptionText();
  const checks = replayChecks(report);
  const passed = checks.filter((c) => c.ok).length;
  const badge = document.getElementById('c-checks-badge');
  if (badge) {
    badge.className = `tag ${passed === checks.length ? 'pass' : 'fail'}`;
    badge.textContent = passed === checks.length ? 'Records match' : 'Review discrepancies';
  }
  el('c-checks').replaceChildren(
    ...checks.map((c) => {
      const li = document.createElement('li');
      const name = document.createElement('p');
      name.className = 'check-name';
      name.textContent = c.name;
      li.append(tag(c.ok ? 'pass' : 'fail', c.ok ? 'PASS' : 'FAIL'), name);
      return li;
    }),
  );
  el('c-b-amount').textContent = saleB.amountXlm;
  renderSteps(el('c-b-steps'), saleB.steps);
  el('c-b-disclosure').textContent =
    `${saleB.keyDisclosures} key leaks found across ${saleB.scanned.requests} RPC requests, ${saleB.scanned.transactions} transactions and ${saleB.scanned.events} contract events.`;
  el('c-window').textContent = fmt(report.contract.revealWindowLedgers);
  el('c-margin').textContent = fmt(saleA.margin);
  el('c-verify-a').textContent = VERIFY_A_LABEL;
  el('c-verify-b').textContent = COMPARE_B_LABEL;
  el('c-verify-a').addEventListener('click', () => void verify('A'));
  el('c-verify-b').addEventListener('click', () => void verify('B'));
}

render();
