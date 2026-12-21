import "./tile-view";
// The engineers' view (#proof): first the comic's testnet sale (proof-c.ts), then the earlier, separate
// checks: live walkthrough with fresh keys, file and contract checks, portable receipt, and the ten
// checks of `pnpm verify`. main.ts imports it the first time the view opens.
import './proof-c';
import { cases, resizeArgs, verifier } from "./resize";
import { StrKey, scValToNative } from '@stellar/stellar-sdk/base';
import {
  bytesToHex,
  hexToBytes,
  receiptFromProof,
  sha256,
  type PortableReceipt,
} from '../../scripts/lib/pq-core';
import { CHECK_NAMES, fixtureUrls, fixtures, runChecks, type CheckOutcome, type Fixture } from './checks';
import {
  deployment,
  describeError,
  explorer,
  formatXlm,
  proof,
  readExecutable,
  releaseTransfer,
  simulateDisputedClaim,
  simulate,
  simulateVerifyDelivery,
} from './stellar';
import {
  FriendbotError,
  contest,
  deliver,
  fundDeal,
  release,
  simulateTamperedDeliver,
  startSession,
  type LiveDeal,
  type Session,
} from './walkthrough';

const MAX_FILE_BYTES = 100 * 1024 * 1024;
const NATIVE_SAC = deployment.tokenContractId;

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) {
    throw new Error(`Missing #${id}`);
  }
  return node as T;
}

const short = (value: string, head = 6, tail = 6): string =>
  value.length <= head + tail + 1 ? value : `${value.slice(0, head)}…${value.slice(-tail)}`;

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function link(href: string, text: string): HTMLAnchorElement {
  const a = document.createElement('a');
  a.href = href;
  a.textContent = text;
  a.target = '_blank';
  a.rel = 'noopener';
  return a;
}

type Tone = 'pass' | 'fail' | 'wait';

function setTag(cell: HTMLElement, tone: Tone, label: string, ...detail: (string | Node)[]): void {
  const tag = document.createElement('span');
  tag.className = `tag ${tone}`;
  tag.textContent = label;
  cell.replaceChildren(tag);
  if (detail.length > 0) {
    cell.append(' ', ...detail);
  }
}

function renderLinks(list: HTMLElement, items: [string, string, string][]): void {
  list.replaceChildren(
    ...items.map(([label, href, id]) => {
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
}

const hashes = fixtures.then(async ({ original, retouched }) => ({
  original: await sha256(original.bytes),
  retouched: await sha256(retouched.bytes),
}));

// ---------- static recorded facts ----------

const dealLink = el<HTMLAnchorElement>('deal-id');
dealLink.textContent = short(deployment.dealIdHex, 8, 8);
dealLink.title = deployment.dealIdHex;
dealLink.href = explorer.tx(proof.createDealTxHash);
const wasmDealLink = el<HTMLAnchorElement>('wasm-deal-id');
wasmDealLink.textContent = short(proof.wasmDealIdHex, 8, 8);
wasmDealLink.title = proof.wasmDealIdHex;
wasmDealLink.href = explorer.tx(proof.wasmDeliverTxHash);
el<HTMLAnchorElement>('photo-link').href = fixtureUrls.original;
el('deployed-at').textContent = deployment.deployedAt.replace('T', ' ').replace(/\.\d+Z$/, ' UTC');

renderLinks(el('links'), [
  ['BellRelease contract', explorer.contract(deployment.bellreleaseContractId), deployment.bellreleaseContractId],
  ['create_deal tx', explorer.tx(proof.createDealTxHash), proof.createDealTxHash],
  ['Retouched photo · failed tx', explorer.tx(proof.failedTransactions.retouched), proof.failedTransactions.retouched],
  ['deliver tx', explorer.tx(proof.deliverTxHash), proof.deliverTxHash],
  ['release tx', explorer.tx(proof.releaseTxHash), proof.releaseTxHash],
  ['contest tx', explorer.tx(proof.contestTxHash), proof.contestTxHash],
  ['Wasm deliver tx', explorer.tx(proof.wasmDeliverTxHash), proof.wasmDeliverTxHash],
]);

// ---------- 1 · live walkthrough ----------

const startButton = el<HTMLButtonElement>('start');
const fundButton = el<HTMLButtonElement>('do-fund');
const deliverButton = el<HTMLButtonElement>('do-deliver');
const releaseButton = el<HTMLButtonElement>('do-release');
const contestButton = el<HTMLButtonElement>('do-contest');
const tamperBox = el<HTMLInputElement>('tamper');
const walkBanner = el('walk-banner');

let session: Session | undefined;
let deal: LiveDeal | undefined;
let liveReceipt: PortableReceipt | undefined;
let startedAt = 0;

const elapsed = (): string => `${((performance.now() - startedAt) / 1000).toFixed(1)} s`;

function setCounters(contractXlm: string, seller: string, status: string): void {
  el('w-contract').textContent = contractXlm;
  el('w-seller').textContent = seller;
  el('w-status').textContent = status;
}

function txLine(out: HTMLElement, label: string, hash: string, ledger: number): void {
  setTag(out, 'pass', label, link(explorer.tx(hash), short(hash, 8, 6)), ` · ledger ${ledger} · ${elapsed()}`);
}

/** Runs one step: busy label, error shown in place, button re-enabled on failure. */
async function step(button: HTMLButtonElement, out: HTMLElement, busy: string, fn: () => Promise<void>): Promise<void> {
  const label = button.textContent ?? '';
  button.disabled = true;
  button.textContent = busy;
  setTag(out, 'wait', 'PENDING');
  try {
    await fn();
  } catch (err) {
    setTag(out, 'fail', 'ERROR', errorText(err));
    button.disabled = false;
  } finally {
    button.textContent = label;
  }
}

function resetSteps(): void {
  deal = undefined;
  for (const button of [fundButton, deliverButton, releaseButton, contestButton]) button.disabled = true;
  tamperBox.disabled = false;
  tamperBox.checked = true;
  for (const id of ['out-fund', 'out-deliver', 'out-decide']) el(id).replaceChildren();
  el('payout').hidden = true;
  setCounters('0', '+0', 'No deal yet');
}

async function start(): Promise<void> {
  startButton.disabled = true;
  walkBanner.hidden = true;
  resetSteps();
  startedAt = performance.now();
  try {
    if (!session) {
      el('walk-sub').textContent =
        'Generating 2 ML-DSA-65 keypairs and funding 2 throwaway accounts via Friendbot…';
      session = await startSession();
    }
    el('walk-sub').textContent = `Ready in ${elapsed()}. Keys live only in this tab.`;
    renderLinks(el('walk-links'), [
      ['Agency (buyer)', explorer.account(session.agency.publicKey()), session.agency.publicKey()],
      ['Photographer (seller)', explorer.account(session.photographer.publicKey()), session.photographer.publicKey()],
    ]);
    el('w-seller-foot').textContent = `Throwaway ${short(session.photographer.publicKey(), 4, 4)}`;
    fundButton.disabled = false;
    fundButton.focus();
  } catch (err) {
    const hint =
      err instanceof FriendbotError
        ? 'Retry in a minute. The recorded deal in sections 2 and 3 still verifies.'
        : 'Testnet did not answer. Retry.';
    el('walk-banner-text').textContent = `${errorText(err)}. ${hint}`;
    walkBanner.hidden = false;
  } finally {
    startButton.disabled = false;
    startButton.textContent = 'Restart walkthrough';
  }
}

startButton.addEventListener('click', () => {
  el('walk-title').scrollIntoView({ behavior: 'smooth', block: 'start' });
  void start();
});
el('walk-retry').addEventListener('click', () => void start());

fundButton.addEventListener('click', () => {
  if (!session) return;
  const s = session;
  void step(fundButton, el('out-fund'), 'Funding…', async () => {
    deal = await fundDeal(s, (await hashes).original);
    const created = deal.createTx;
    setTag(el('out-fund'), 'pass', 'FUNDED', link(explorer.tx(created), short(created, 8, 6)), ` · ${elapsed()}`);
    setCounters('100', '+0', 'Funded');
    deliverButton.disabled = false;
  });
});

deliverButton.addEventListener('click', () => {
  if (!session || !deal) return;
  const [s, d] = [session, deal];
  const out = el('out-deliver');
  void step(deliverButton, out, 'Delivering…', async () => {
    const { original, retouched } = await hashes;
    if (tamperBox.checked) {
      const sim = await simulateTamperedDeliver(d, retouched);
      if (sim.ok) {
        throw new Error('The retouched photo was accepted');
      }
      setTag(out, 'fail', 'BLOCKED in CAP-87', `${describeError(sim.error)} · ${sim.latencyMs} ms. Untick to deliver the original.`);
      deliverButton.disabled = false;
      return;
    }
    const tx = await deliver(s, d, original);
    txLine(out, 'DELIVERED', tx.hash, tx.ledger);
    tamperBox.disabled = true;
    setCounters('100', '+0', 'Delivered');
    releaseButton.disabled = false;
    contestButton.disabled = false;
  });
});

/** Horizon ingests a few seconds behind RPC: retry until the credit shows up. */
async function sellerCredit(hash: string, seller: string): Promise<bigint> {
  for (let attempt = 0; attempt < 10; attempt++) {
    const { sellerCredited } = await releaseTransfer(hash, seller);
    if (sellerCredited > 0n) return sellerCredited;
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error('Horizon has not indexed the payout yet');
}

releaseButton.addEventListener('click', () => {
  if (!session || !deal) return;
  const [s, d] = [session, deal];
  const out = el('out-decide');
  contestButton.disabled = true;
  void step(releaseButton, out, 'Releasing…', async () => {
    const { tx, receipt } = await release(s, d, (await hashes).original);
    liveReceipt = receipt;
    txLine(out, 'RELEASED', tx.hash, tx.ledger);
    setCounters('0', '+…', 'Released');
    el('payout').hidden = false;
    el('receipt-sub').textContent = `Live deal ${short(receipt.deal_id, 8, 8)}: both ML-DSA-65 signatures and public keys. Re-check offline with any FIPS 204 library.`;
    // The payout is final; a slow Horizon only delays the counter.
    const credited = await sellerCredit(tx.hash, s.photographer.publicKey()).catch(() => undefined);
    setCounters('0', credited === undefined ? '+? (Horizon lagging)' : `+${formatXlm(credited)}`, 'Released');
  }).finally(() => {
    if (!releaseButton.disabled) contestButton.disabled = false;
  });
});

contestButton.addEventListener('click', () => {
  if (!session || !deal) return;
  const [s, d] = [session, deal];
  const out = el('out-decide');
  releaseButton.disabled = true;
  void step(contestButton, out, 'Contesting…', async () => {
    const tx = await contest(s, d, (await hashes).original);
    setCounters('100', '+0', 'Disputed');
    const claim = await simulateDisputedClaim(bytesToHex(d.dealId));
    const claimNote = claim.ok ? ' · claim() unexpectedly allowed' : ` · claim() BLOCKED ${describeError(claim.error)}`;
    setTag(out, 'pass', 'DISPUTED', link(explorer.tx(tx.hash), short(tx.hash, 8, 6)), `${claimNote} · ${elapsed()}`);
  }).finally(() => {
    if (!contestButton.disabled) releaseButton.disabled = false;
  });
});

// ---------- 2 · contract-ID verifier, file hashing, receipt ----------

const contractInput = el<HTMLInputElement>('contract-id');
contractInput.value = deployment.bellreleaseContractId;

async function verifyContract(contractId: string): Promise<void> {
  const exec = el('v-exec');
  const verdict = el('v-verdict');
  if (!StrKey.isValidContract(contractId)) {
    setTag(exec, 'fail', 'INVALID', 'Expected a C… contract ID');
    verdict.textContent = '—';
    return;
  }
  setTag(exec, 'wait', 'READING');
  verdict.textContent = '—';
  try {
    const executable = await readExecutable(contractId);
    if (executable.kind !== 'wasm') {
      const what = executable.kind === 'asset' ? 'Stellar Asset Contract (built-in, no Wasm)' : executable.type;
      setTag(exec, 'fail', 'NO WASM', what);
      setTag(verdict, 'fail', 'BLOCKED', 'no Wasm bytecode to match the paid hash');
      return;
    }
    const wasmLink = link(explorer.contract(contractId), short(executable.hashHex, 10, 6));
    wasmLink.title = executable.hashHex;
    setTag(exec, 'pass', 'WASM', 'wasm_hash ', wasmLink);
    setTag(verdict, 'wait', 'SIMULATING');
    const sim = await simulateVerifyDelivery(hexToBytes(executable.hashHex), proof.wasmDealIdHex);
    if (sim.ok) {
      setTag(verdict, 'pass', 'VERIFIED', `on-chain bytecode matches the sealed Wasm · ${sim.latencyMs} ms`);
    } else {
      setTag(verdict, 'fail', 'BLOCKED in CAP-87', `${describeError(sim.error)} · ${sim.latencyMs} ms`);
    }
  } catch (err) {
    setTag(exec, 'wait', 'NO ANSWER', errorText(err));
  }
}

el('contract-form').addEventListener('submit', (event) => {
  event.preventDefault();
  void verifyContract(contractInput.value.trim());
});
el('try-sac').addEventListener('click', () => {
  contractInput.value = contractInput.value === NATIVE_SAC ? deployment.bellreleaseContractId : NATIVE_SAC;
  void verifyContract(contractInput.value);
});

const journal = el('journal-body');
const simError = el('sim-error');
const fileInput = el<HTMLInputElement>('file-input');
const simControls = [el<HTMLButtonElement>('try-original'), el<HTMLButtonElement>('try-retouched'), fileInput];

async function attempt(file: Fixture): Promise<void> {
  simError.hidden = true;
  simControls.forEach((c) => (c.disabled = true));
  const row = document.createElement('tr');
  const [nameCell, hashCell, verdictCell, latencyCell] = Array.from({ length: 4 }, () => document.createElement('td')) as [
    HTMLTableCellElement,
    HTMLTableCellElement,
    HTMLTableCellElement,
    HTMLTableCellElement,
  ];
  nameCell.textContent = file.name;
  hashCell.className = latencyCell.className = 'mono';
  setTag(verdictCell, 'wait', 'SIMULATING');
  row.append(nameCell, hashCell, verdictCell, latencyCell);
  journal.querySelector('.empty')?.remove();
  journal.prepend(row);

  try {
    const hash = await sha256(file.bytes);
    hashCell.textContent = short(bytesToHex(hash), 8, 4);
    hashCell.title = bytesToHex(hash);
    const sim = await simulateVerifyDelivery(hash);
    if (sim.ok) {
      setTag(verdictCell, 'pass', 'VERIFIED');
    } else {
      setTag(verdictCell, 'fail', 'BLOCKED in CAP-87', describeError(sim.error));
    }
    latencyCell.textContent = `${sim.latencyMs} ms`;
  } catch (err) {
    setTag(verdictCell, 'wait', 'NO ANSWER', errorText(err));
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

el('try-original').addEventListener('click', () => void fixtures.then((f) => attempt(f.original)));
el('try-retouched').addEventListener('click', () => void fixtures.then((f) => attempt(f.retouched)));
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

el('download-receipt').addEventListener('click', () => {
  const receipt = liveReceipt ?? receiptFromProof(deployment, proof);
  const blob = new Blob([`${JSON.stringify(receipt, null, 2)}\n`], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `bellrelease-receipt-${receipt.deal_id.slice(0, 8)}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
});

// ---------- 3 · audit ----------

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

async function runAudit(): Promise<void> {
  el('banner').hidden = true;
  const summary = el('audit-summary');
  summary.className = 'panel-sub';
  summary.textContent = 'Checking…';
  for (const row of checkRows) {
    row.status.className = 'tag wait';
    row.status.textContent = '[ … ]';
    row.detail.textContent = 'Checking…';
  }

  const results: CheckOutcome[] = [];
  await runChecks((index, result) => {
    results[index] = result;
    const row = checkRows[index];
    if (!row) return;
    row.status.className = `tag ${result.status}`;
    row.status.textContent = result.status === 'pass' ? '[PASS]' : '[FAIL]';
    row.detail.textContent = result.detail;
  });

  const passed = results.filter((r) => r.status === 'pass').length;
  summary.textContent = passed === CHECK_NAMES.length ? 'Records match' : 'Review discrepancies';
  summary.className = `panel-sub ${passed === CHECK_NAMES.length ? 'ok' : 'bad'}`;
  const auditBadge = document.getElementById('audit-badge');
  if (auditBadge) {
    auditBadge.className = `tag ${passed === CHECK_NAMES.length ? 'pass' : 'fail'}`;
    auditBadge.textContent = passed === CHECK_NAMES.length ? 'Records match' : 'Review discrepancies';
  }
  if (results.some((r) => r.status === 'fail' && r.network)) {
    el('banner-text').textContent =
      'Some Stellar testnet endpoints could not be reached. Results are incomplete, not negative.';
    el('banner').hidden = false;
  }
}

el('retry').addEventListener('click', () => void runAudit());

// Auto-run when the view first opens so judges see live results immediately.
void runAudit();
void verifyContract(contractInput.value);

// These are fixed public examples. Checking them never opens or changes a deal.
const resizeButton = document.querySelector<HTMLButtonElement>('#resize-check')!;
resizeButton.onclick = async () => {
  const output = document.getElementById('resize-results')!;
  resizeButton.disabled = true;
  output.textContent = 'Checking four examples on Stellar testnet…';
  try {
    const results = await Promise.all(cases.map(async ({label, input, expected}) => {
      const result = await simulate(verifier, 'verify', ...resizeArgs(input));
      if (!result.ok) return label + ' — simulation failed';
      const value = scValToNative(result.retval);
      if (value !== expected) return label + ' — unexpected result';
      return label + (value ? ' — accepted' : ' — rejected');
    }));
    output.replaceChildren(...results.map(text => {
      const row = document.createElement('div');
      row.textContent = text;
      return row;
    }));
  } catch {
    output.textContent = 'Could not reach the verifier. Retry or check the recorded transactions.';
  } finally {
    resizeButton.disabled = false;
  }
};

const deliveryButton = document.querySelector<HTMLButtonElement>('#check-delivery')!;
deliveryButton.onclick = async () => {
  const output = document.getElementById('delivery-results')!;
  deliveryButton.disabled = true;
  output.textContent = 'Checking Horizon and the delivery contract…';
  try {
    const { checkDelivery } = await import('./delivery');
    const results = await checkDelivery();
    output.replaceChildren(...results.map(text => {
      const row = document.createElement('div');
      row.textContent = text;
      return row;
    }));
  } catch {
    output.textContent = 'Unable to confirm all records. Retry or inspect the recorded transactions.';
  } finally {
    deliveryButton.disabled = false;
  }
};
