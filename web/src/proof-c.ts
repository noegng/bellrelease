// Section 1 of the proof view: prototype C's sale A (the comic) and sale B (refunded), from the recorded
// run, with an on-demand re-read of every transaction from Horizon. Reads only; nothing is signed.
import { liveVerdict, replayChecks, report, saleA, saleB, type ReplayStep } from './replay';
import { horizonTransaction, NetworkError } from './stellar';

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
  SUCCESS: ['pass', 'SUCCESS'],
  FAILED: ['fail', 'FAILED'],
  REFUSED_IN_SIMULATION: ['idle', 'SIMULATED'],
};

const liveCells = new Map<ReplayStep, HTMLElement>();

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
      if (s.hash) {
        const a = document.createElement('a');
        a.href = s.href;
        a.target = '_blank';
        a.rel = 'noopener';
        a.className = 'mono';
        a.textContent = `${short(s.hash)} ↗`;
        const live = document.createElement('span');
        live.className = 'replay-live';
        live.textContent = 'Not checked yet';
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

async function reread(): Promise<void> {
  const button = el<HTMLButtonElement>('c-reread');
  const note = el('c-reread-note');
  button.disabled = true;
  note.textContent = 'Checking Horizon…';
  let match = 0;
  let total = 0;
  let unreachable = 0;
  await Promise.all(
    [...liveCells].map(async ([s, cell]) => {
      total += 1;
      cell.replaceChildren(tag('wait', 'CHECKING'));
      try {
        const tx = await horizonTransaction(s.hash!);
        const verdict = liveVerdict(s, tx);
        if (verdict === 'match') match += 1;
        cell.replaceChildren(verdict === 'match' ? tag('pass', 'CONFIRMED') : tag('fail', 'DIFFERS'));
      } catch (err) {
        unreachable += 1;
        cell.replaceChildren(tag('idle', 'UNREAD'), ` ${err instanceof NetworkError ? 'Horizon unreachable' : 'Not found'}`);
      }
    }),
  );
  note.textContent = unreachable
    ? `${match}/${total} confirmed · ${unreachable} unread`
    : `${match}/${total} confirmed live on Horizon`;
  button.disabled = false;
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
  const d = saleA.decryption;
  el('c-decrypt').textContent =
    `Using the key published on Stellar, the agency decrypted ${fmt(d.bytes)} RGB bytes and rebuilt a PNG matching the original SHA-256 (${short(d.rebuiltPngSha256)}). Another agency key fails.`;
  const checks = replayChecks(report);
  const passed = checks.filter((c) => c.ok).length;
  const badge = document.getElementById('c-checks-badge');
  if (badge) {
    badge.className = `tag ${passed === checks.length ? 'pass' : 'fail'}`;
    badge.textContent = `${passed}/${checks.length} PASS`;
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
  el('c-reread').addEventListener('click', () => void reread());
}

render();
void reread();
