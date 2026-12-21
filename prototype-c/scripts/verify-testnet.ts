// Independent check of deployments/testnet.json, without any key: reads the testnet through RPC (and Horizon
// for transactions older than the RPC retention window) and recomputes what can be recomputed publicly.
//
//   node scripts/verify-testnet.ts
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { groth16 } from 'snarkjs';
import { offerBinding } from '../src/binding.ts';
import { createZkcp } from '../src/zkcp.ts';
import type { PublicOffer } from '../src/seller.ts';
import { EXISTING_PUBLIC_JSON, FIXTURES_DIR, PROTO_ROOT } from '../src/paths.ts';
import { HORIZON_URL, NATIVE_SAC, PASSPHRASE, RecordingRpc, contractCode, rawRpc, readDeal, sacBalance, toArgs } from '../src/testnet.ts';

const report = JSON.parse(readFileSync(join(PROTO_ROOT, 'deployments/testnet.json'), 'utf8'));
const results: { check: string; ok: boolean; detail?: string }[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  results.push({ check: name, ok, ...(detail === undefined ? {} : { detail: typeof detail === 'string' ? detail : JSON.stringify(detail) }) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : `  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
};

const net = new RecordingRpc();
const S = net.server;
const contract: string = report.contract.id;

// Network and code.
const network = await rawRpc('getNetwork');
check('network is Stellar testnet, protocol 30', network.passphrase === PASSPHRASE && network.protocolVersion === 30, `${network.protocolVersion}`);
const code = await contractCode(S, contract);
check('deployed wasm hash = recorded hash', code.wasmHash === report.contract.wasmSha256 && code.codeLive, code.wasmHash);
const localWasm = join(PROTO_ROOT, 'contract/target/wasm32v1-none/release/bellrelease_zkcp.wasm');
if (existsSync(localWasm)) {
  const h = createHash('sha256').update(readFileSync(localWasm)).digest('hex');
  check('local build (stellar contract build) has the deployed hash', h === code.wasmHash, h);
}

// Included transactions: status, ledger and fee, from RPC or Horizon.
async function txStatus(hash: string): Promise<{ status: string; ledger?: number; fee?: string; via: string }> {
  const r = await rawRpc('getTransaction', { hash });
  if (r.status !== 'NOT_FOUND') return { status: r.status, ledger: r.ledger, via: 'rpc' };
  const h = await fetch(`${HORIZON_URL}/transactions/${hash}`);
  if (!h.ok) return { status: 'NOT_FOUND', via: 'rpc+horizon' };
  const t = (await h.json()) as { successful: boolean; ledger: number; fee_charged: string };
  return { status: t.successful ? 'SUCCESS' : 'FAILED', ledger: t.ledger, fee: t.fee_charged, via: 'horizon' };
}
for (const t of report.includedTransactions as { label: string; hash: string; status: string; ledger: number }[]) {
  const s = await txStatus(t.hash);
  check(`tx ${t.label}`, s.status === t.status && s.ledger === t.ledger, `${s.status} ledger ${s.ledger} via ${s.via}`);
}

// Deal states read now from the ledger.
const z = await createZkcp();
const vkey = JSON.parse(readFileSync(join(FIXTURES_DIR, 'vkey.json'), 'utf8'));
const [orig, preview] = (JSON.parse(readFileSync(EXISTING_PUBLIC_JSON, 'utf8')) as string[]).map(BigInt) as [bigint, bigint];
for (const name of ['A', 'B', 'C'] as const) {
  const r = report.deals[name];
  const deal = await readDeal(S, contract, BigInt(r.dealId));
  const offer = JSON.parse(readFileSync(join(PROTO_ROOT, r.offerFile), 'utf8')) as PublicOffer;
  const s = offer.publicSignals.map(BigInt);
  if (deal.state === 'Missing') {
    check(`deal ${name} present on chain`, false, 'archived or testnet reset');
    continue;
  }
  const terms = { contract, dealId: BigInt(r.dealId), seller: deal.seller, buyer: deal.buyer, thirdParty: report.accounts.thirdParty, token: deal.token, amount: deal.amount, claimDeadlineLedger: deal.claimDeadlineLedger };
  check(`deal ${name}: on-chain terms = recorded`, deal.seller === report.accounts.amara && deal.buyer === report.accounts.agency && deal.token === NATIVE_SAC && deal.amount.toString() === r.amountStroops && deal.claimDeadlineLedger === r.claimDeadlineLedger);
  check(`deal ${name}: proof binds these on-chain terms`, s[8] === offerBinding(terms));
  check(`deal ${name}: offer key lock = on-chain key lock`, s[3] === deal.keyLock);
  check(`deal ${name}: ciphertext matches its commitment`, z.hasher.ciphertextCommitment(offer.ciphertext.map(BigInt)) === s[2]);
  check(`deal ${name}: commitments = zk/public.json (original + 2×2 preview)`, s[0] === orig && s[1] === preview);
  check(`deal ${name}: Groth16 proof verifies off chain`, await groth16.verify(vkey, offer.publicSignals, offer.proof));
  if (name === 'B') {
    check('deal B: Refunded, no key secret on chain', deal.state === 'Refunded' && deal.keySecret === undefined, deal.state);
  } else {
    check(`deal ${name}: Claimed with a key secret`, deal.state === 'Claimed' && deal.keySecret !== undefined, deal.state);
    check(`deal ${name}: Poseidon(published key) = key lock (circomlib)`, deal.keySecret !== undefined && z.keyLock(deal.keySecret) === deal.keyLock);
  }
  if (name === 'A') {
    check('deal A: locked before its claim deadline, paid after it', report.deals.A.lock.ledger <= deal.claimDeadlineLedger && report.deals.A.claimAttempts.at(-1).ledger > deal.claimDeadlineLedger, `lock ${report.deals.A.lock.ledger}, deadline ${deal.claimDeadlineLedger}, claim ${report.deals.A.claimAttempts.at(-1).ledger}`);
    check('deal A: reveal deadline = lock ledger + 720', deal.revealDeadlineLedger === report.deals.A.lock.ledger + 720, `${deal.revealDeadlineLedger}`);
  }
}
check('escrow SAC balance is 0', (await sacBalance(S, NATIVE_SAC, contract)) === 0n);

// Refusals that can still be replayed today (simulations, nothing signed or sent).
const anyAccount = report.accounts.thirdParty as string;
const refuse = async (label: string, fn: string, args: Parameters<RecordingRpc['refusal']>[3], code: number) => {
  try {
    const r = await net.refusal(anyAccount, contract, fn, args, label);
    check(`simulation refused: ${label}`, !r.ok && r.contractError === code, r.contractError ?? r.error);
  } catch (e) {
    check(`simulation refused: ${label}`, false, `source account unavailable (${(e as Error).message.slice(0, 80)})`);
  }
};
await refuse('claim A again with the public key', 'claim', [toArgs.u64(1n), toArgs.fr(BigInt(report.deals.A.keySecretPublishedOnChain))], 10);
await refuse('refund A after payment', 'refund', [toArgs.u64(1n)], 10);
await refuse('refund B twice', 'refund', [toArgs.u64(2n)], 10);
await refuse('claim B with a random key', 'claim', [toArgs.u64(2n), toArgs.fr(z.randomFieldElement())], 10);

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks pass`);
await (globalThis as { curve_bn128?: { terminate(): Promise<void> } }).curve_bn128?.terminate();
process.exit(failed.length ? 1 : 0);
