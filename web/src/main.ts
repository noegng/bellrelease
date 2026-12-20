import './style.css';
import { DEAL_STATUS, bytesToHex, sha256 } from '../../scripts/lib/pq-core';
import {
  AMOUNT_STROOPS,
  CHECK_NAMES,
  fixtures,
  runChecks,
  type CheckOutcome,
  type Fixture,
  type LiveFacts,
} from './checks';
import { deployment, describeError, explorer, formatXlm, proof, simulateVerifyDelivery } from './stellar';

const MAX_FILE_BYTES = 100 * 1024 * 1024;

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) {
    throw new Error(`Missing #${id}`);
  }
  return node as T;
}

const short = (value: string, head = 6, tail = 6): string =>
  value.length <= head + tail + 1 ? value : `${value.slice(0, head)}…${value.slice(-tail)}`;

function link(href: string, text: string): HTMLAnchorElement {
  const a = document.createElement('a');
  a.href = href;
  a.textContent = text;
  a.target = '_blank';
  a.rel = 'noopener';
  return a;
}

type Tone = 'pass' | 'fail' | 'wait';

function setTag(cell: HTMLElement, tone: Tone, label: string, detail?: string): void {
  const tag = document.createElement('span');
  tag.className = `tag ${tone}`;
  tag.textContent = label;
  cell.replaceChildren(tag);
  if (detail) {
    cell.append(` ${detail}`);
  }
}

// ---------- static recorded facts ----------

const dealLink = el<HTMLAnchorElement>('deal-id');
dealLink.textContent = short(deployment.dealIdHex, 8, 8);
dealLink.title = deployment.dealIdHex;
dealLink.href = explorer.tx(proof.createDealTxHash);

el('deployed-at').textContent = deployment.deployedAt.replace('T', ' ').replace(/\.\d+Z$/, ' UTC');

const linkItems: [string, string, string][] = [
  ['BellRelease contract', explorer.contract(deployment.bellreleaseContractId), deployment.bellreleaseContractId],
  ['create_deal tx', explorer.tx(proof.createDealTxHash), proof.createDealTxHash],
  ['deliver tx', explorer.tx(proof.deliverTxHash), proof.deliverTxHash],
  ['release tx', explorer.tx(proof.releaseTxHash), proof.releaseTxHash],
];
el('links').replaceChildren(
  ...linkItems.map(([label, href, id]) => {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = label;
    const a = link(href, short(id, 8, 8));
    a.className = 'mono';
    a.title = id;
    li.append(name, a);
    return li;
  }),
);

const checkRows = CHECK_NAMES.map((name) => {
  const li = document.createElement('li');
  const status = document.createElement('span');
  const body = document.createElement('div');
  const title = document.createElement('p');
  title.className = 'check-name';
  title.textContent = name;
  const detail = document.createElement('p');
  detail.className = 'check-detail mono';
  body.append(title, detail);
  li.append(status, body);
  return { li, status, detail };
});
el('checks').replaceChildren(...checkRows.map((row) => row.li));

// ---------- live verification ----------

const runButton = el<HTMLButtonElement>('run');
const banner = el('banner');

function renderCheck(index: number, result: CheckOutcome): void {
  const row = checkRows[index];
  if (!row) return;
  row.status.className = `tag ${result.status}`;
  row.status.textContent = result.status === 'pass' ? '[PASS]' : '[FAIL]';
  row.detail.textContent = result.detail;
}

function renderFacts(facts: LiveFacts): void {
  const { deal, contractBalance, transfer, releaseTx, verifyOriginal, verifyTampered } = facts;
  if (deal) {
    const released = deal.status === DEAL_STATUS.Released;
    const statusLabel = released ? 'Released' : `status ${deal.status}`;
    setTag(el('live-status'), released ? 'pass' : 'fail', statusLabel, `ledger ${deal.latestLedger}`);
    const amountOk = deal.amountStroops === AMOUNT_STROOPS;
    setTag(el('live-amount'), amountOk ? 'pass' : 'fail', `${formatXlm(deal.amountStroops)} XLM`);
    const hashOk = deal.deliveredHashHex === proof.originalFileHashHex;
    const hashShort = short(deal.deliveredHashHex ?? '—', 10, 6);
    setTag(el('live-hash'), hashOk ? 'pass' : 'fail', hashOk ? '= original' : 'MISMATCH', hashShort);
  }
  if (contractBalance !== undefined) {
    el('contract-now').textContent = formatXlm(contractBalance);
    el('contract-foot').textContent = `Live SAC balance(contract) · ${contractBalance === 0n ? 'escrow empty' : 'funds still held'}`;
  }
  if (transfer && releaseTx) {
    el('studio-gain').textContent = `+${formatXlm(transfer.sellerCredited)}`;
    el('studio-foot').replaceChildren(
      'Horizon account_credited · ',
      link(explorer.tx(releaseTx.hash), `ledger ${releaseTx.ledger}`),
    );
  }
  if (verifyOriginal && verifyTampered) {
    const cell = el('live-cap87');
    const originalOk = verifyOriginal.ok;
    const tamperedBlocked = !verifyTampered.ok;
    cell.replaceChildren();
    const original = document.createElement('div');
    setTag(original, originalOk ? 'pass' : 'fail', originalOk ? 'PASS' : 'FAIL', 'original');
    const tampered = document.createElement('div');
    const tamperedLabel = tamperedBlocked ? 'BLOCKED (expected)' : 'ACCEPTED';
    setTag(tampered, tamperedBlocked ? 'pass' : 'fail', tamperedLabel, 'tampered');
    cell.append(original, tampered);
  }
}

function resetLive(): void {
  for (const id of ['live-status', 'live-amount', 'live-hash', 'live-cap87', 'contract-foot', 'studio-foot']) {
    el(id).textContent = 'Checking…';
  }
  el('contract-now').textContent = '…';
  el('studio-gain').textContent = '+…';
  for (const row of checkRows) {
    row.status.className = 'tag wait';
    row.status.textContent = '[ … ]';
    row.detail.textContent = 'Checking…';
  }
}

async function runVerification(): Promise<void> {
  runButton.disabled = true;
  runButton.textContent = 'Verifying…';
  banner.hidden = true;
  const summary = el('audit-summary');
  summary.className = 'panel-sub';
  summary.textContent = 'Checking…';
  resetLive();

  const facts: LiveFacts = {};
  const results: CheckOutcome[] = [];
  await runChecks(facts, (index, result) => {
    results[index] = result;
    renderCheck(index, result);
    renderFacts(facts);
  });

  const passed = results.filter((r) => r.status === 'pass').length;
  summary.textContent = `${passed}/${CHECK_NAMES.length} checks passed · ${new Date().toISOString().slice(11, 19)} UTC`;
  summary.className = `panel-sub ${passed === CHECK_NAMES.length ? 'ok' : 'bad'}`;

  if (results.some((r) => r.status === 'fail' && r.network)) {
    el('banner-text').textContent =
      'Some Stellar testnet endpoints could not be reached. Results are incomplete, not negative. Retry.';
    banner.hidden = false;
  }
  runButton.disabled = false;
  runButton.textContent = 'Run again';
}

runButton.addEventListener('click', () => void runVerification());
el('retry').addEventListener('click', () => void runVerification());

// ---------- interactive CAP-87 file verifier ----------

const journal = el('journal-body');
const simError = el('sim-error');
const fileInput = el<HTMLInputElement>('file-input');
const simControls = [el<HTMLButtonElement>('try-original'), el<HTMLButtonElement>('try-tampered'), fileInput];

async function attempt(file: Fixture): Promise<void> {
  simError.hidden = true;
  simControls.forEach((c) => (c.disabled = true));
  const row = document.createElement('tr');
  const cells = Array.from({ length: 5 }, () => document.createElement('td'));
  const [nameCell, hashCell, verdictCell, ledgerCell, latencyCell] = cells as [
    HTMLTableCellElement,
    HTMLTableCellElement,
    HTMLTableCellElement,
    HTMLTableCellElement,
    HTMLTableCellElement,
  ];
  nameCell.textContent = file.name;
  for (const cell of [hashCell, ledgerCell, latencyCell]) cell.className = 'mono';
  setTag(verdictCell, 'wait', 'SIMULATING…');
  row.append(...cells);
  journal.querySelector('.empty')?.remove();
  journal.prepend(row);

  try {
    const hash = await sha256(file.bytes);
    const hashHex = bytesToHex(hash);
    hashCell.textContent = short(hashHex, 8, 4);
    hashCell.title = hashHex;
    const isOriginal = hashHex === proof.originalFileHashHex;
    const sim = await simulateVerifyDelivery(hash);
    if (sim.ok) {
      setTag(verdictCell, isOriginal ? 'pass' : 'fail', 'VERIFIED (CAP-87 PASS)');
    } else {
      const reason = describeError(sim.error);
      const label = isOriginal ? 'REJECTED' : 'BLOCKED (expected)';
      setTag(verdictCell, isOriginal ? 'fail' : 'pass', label, `CAP-87 ${reason}`);
    }
    ledgerCell.textContent = String(sim.latestLedger);
    latencyCell.textContent = `${sim.latencyMs} ms`;
  } catch (err) {
    setTag(verdictCell, 'wait', 'NO ANSWER', err instanceof Error ? err.message : String(err));
    ledgerCell.textContent = '—';
    latencyCell.textContent = '—';
  } finally {
    simControls.forEach((c) => (c.disabled = false));
  }
}

async function attemptLocalFile(file: File | undefined): Promise<void> {
  if (!file) return;
  if (file.size > MAX_FILE_BYTES) {
    simError.textContent = 'Choose a file under 100 MB.';
    simError.hidden = false;
    return;
  }
  await attempt({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
}

el('try-original').addEventListener('click', () => void attempt(fixtures.original));
el('try-tampered').addEventListener('click', () => void attempt(fixtures.tampered));
fileInput.addEventListener('change', () => {
  void attemptLocalFile(fileInput.files?.[0]);
  fileInput.value = '';
});

const drop = el('drop');
drop.addEventListener('dragover', (event) => {
  event.preventDefault();
  drop.classList.add('over');
});
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (event) => {
  event.preventDefault();
  drop.classList.remove('over');
  if (!fileInput.disabled) {
    void attemptLocalFile(event.dataTransfer?.files[0]);
  }
});

// Auto-run on load so judges see live results immediately.
void runVerification();
