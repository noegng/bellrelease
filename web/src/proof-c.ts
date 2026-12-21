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
      detail.textContent = `Ledger ${fmt(s.ledger)} · ${s.detail}`;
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
        live.textContent = 'Not read yet';
        liveCells.set(s, live);
        foot.append(`${s.label} · `, a, ' · ', live);
      } else {
        foot.textContent = `${s.label} · no transaction: a refused call is only simulated, never sent.`;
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
  note.textContent = 'Reading Horizon…';
  let match = 0;
  let total = 0;
  let unreachable = 0;
  await Promise.all(
    [...liveCells].map(async ([s, cell]) => {
      total += 1;
      cell.replaceChildren(tag('wait', 'READING'));
      try {
        const tx = await horizonTransaction(s.hash!);
        const verdict = liveVerdict(s, tx);
        if (verdict === 'match') match += 1;
        cell.replaceChildren(
          verdict === 'match' ? tag('pass', 'SAME NOW') : tag('fail', 'DIFFERS'),
          ` Horizon: ${tx.successful ? 'successful' : 'failed'}, ledger ${fmt(tx.ledger)}`,
        );
      } catch (err) {
        unreachable += 1;
        cell.replaceChildren(tag('idle', 'UNREAD'), ` ${err instanceof NetworkError ? 'Horizon unreachable' : 'Not found (testnet reset?)'}`);
      }
    }),
  );
  note.textContent = `${match} of ${total} recorded transactions read back identical${unreachable ? `; ${unreachable} could not be read` : ''}.`;
  button.disabled = false;
}

function render(): void {
  const contract = el<HTMLAnchorElement>('c-contract');
  contract.href = report.contract.explorer;
  contract.textContent = short(report.contract.id);
  el('c-amount').textContent = saleA.amountXlm;
  el('c-date').textContent = new Date(report.date).toUTCString().replace(/:\d\d GMT$/, ' UTC');
  renderSteps(el('c-steps'), saleA.steps);
  el('c-timeline').textContent =
    `Original deadline: ledger ${fmt(saleA.claimDeadline)}. Reserved at ledger ${fmt(saleA.steps[1]!.ledger)}, which froze refunds until ledger ${fmt(saleA.revealDeadline)}. ` +
    `Paid at ledger ${fmt(saleA.steps[3]!.ledger)}: after the original deadline, inside the reserved window.`;
  const d = saleA.decryption;
  el('c-decrypt').textContent =
    `The agency read the published key from the ledger, decrypted ${fmt(d.bytes)} RGB bytes and rebuilt a PNG whose SHA-256 ` +
    `(${short(d.rebuiltPngSha256)}) equals the original file’s. Another agency key fails. This decryption is checked on the agency side: ` +
    'the public can check the proof and the key lock, not the decryption, because the agency’s key stays private.';
  el('c-checks').replaceChildren(
    ...replayChecks(report).map((c) => {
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
    `Key of sale B found in ${saleB.keyDisclosures} places: scanned ${saleB.scanned.requests} RPC requests, ${saleB.scanned.transactions} included transactions and ${saleB.scanned.events} contract events.`;
  el('c-window').textContent = fmt(report.contract.revealWindowLedgers);
  el('c-margin').textContent = fmt(saleA.margin);
  el('c-reread').addEventListener('click', () => void reread());
}

render();
void reread();
