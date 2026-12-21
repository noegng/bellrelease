// Independent check of deployments/hd-testnet.json, without any key: reads the testnet through RPC (Horizon
// for transactions past the RPC retention window), re-verifies the 225 proofs of the public offer and
// recomputes, from the ledger alone, the sale binding every proof must carry.
//
//   node scripts/hd-verify-testnet.ts
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { rpc, scValToNative, xdr } from '@stellar/stellar-sdk';
import { offerBinding } from '../src/binding.ts';
import { contractDataKey, dealKey } from '../src/chain.ts';
import { verifyHdOffer } from '../src/hd/buyer.ts';
import { parseHdDeal } from '../src/hd/escrow.ts';
import type { HdOffer } from '../src/hd/offer.ts';
import { networkId } from '../src/hd/sale.ts';
import { HD_1080P } from '../src/hd/tiles.ts';
import { decodePngRgb } from '../src/png.ts';
import { FIXTURES_DIR, PROTO_ROOT } from '../src/paths.ts';
import { HORIZON_URL, NATIVE_SAC, PASSPHRASE, RecordingRpc, contractCode, rawRpc, sacBalance, toArgs } from '../src/testnet.ts';
import { createZkcp } from '../src/zkcp.ts';

const report = JSON.parse(readFileSync(join(PROTO_ROOT, 'deployments/hd-testnet.json'), 'utf8'));
const results: { check: string; ok: boolean }[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  results.push({ check: name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : `  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
};
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const hex32 = (v: bigint) => v.toString(16).padStart(64, '0');

const net = new RecordingRpc();
const S = net.server;
const contract: string = report.contract.id;

// Network, code, verification key.
const network = await rawRpc('getNetwork');
check('network is Stellar testnet, protocol 30', network.passphrase === PASSPHRASE && network.protocolVersion === 30, `${network.protocolVersion}`);
const code = await contractCode(S, contract);
check('deployed wasm hash = recorded hash', code.wasmHash === report.contract.wasmSha256 && code.codeLive, code.wasmHash);
const localWasm = join(PROTO_ROOT, 'contract-hd/target/wasm32v1-none/release/bellrelease_zkcp_hd.wasm');
if (existsSync(localWasm)) check('local build of contract-hd has the deployed hash', sha256(readFileSync(localWasm)) === code.wasmHash);
else console.log('Optional local Wasm comparison requires pnpm contract-hd:build.');
const vkeyBytes = readFileSync(join(FIXTURES_DIR, 'hd-vkey.json'));
const vkSim = await net.simulate(await net.build(report.accounts.thirdParty, net.call(contract, 'hd_vk_sha256')), 'hd_vk_sha256');
const onChainVk = vkSim.rec.ok ? Buffer.from(scValToNative((vkSim.sim as rpc.Api.SimulateTransactionSuccessResponse).result!.retval) as Buffer).toString('hex') : 'simulation failed';
check('contract names fixtures/hd-vkey.json as the tile verification key', onChainVk === sha256(vkeyBytes), onChainVk.slice(0, 16));

async function txStatus(hash: string): Promise<{ status: string; ledger?: number; via: string }> {
  const r = await rawRpc('getTransaction', { hash });
  if (r.status !== 'NOT_FOUND') return { status: r.status, ledger: r.ledger, via: 'rpc' };
  const h = await fetch(`${HORIZON_URL}/transactions/${hash}`);
  if (!h.ok) return { status: 'NOT_FOUND', via: 'rpc+horizon' };
  const t = (await h.json()) as { successful: boolean; ledger: number };
  return { status: t.successful ? 'SUCCESS' : 'FAILED', ledger: t.ledger, via: 'horizon' };
}
for (const t of report.includedTransactions as { label: string; hash: string; status: string; ledger: number }[]) {
  const s = await txStatus(t.hash);
  check(`tx ${t.label}`, s.status === t.status && s.ledger === t.ledger, `${s.status} ledger ${s.ledger} via ${s.via}`);
}

async function readHd(dealId: bigint) {
  const e = (await S.getLedgerEntries(contractDataKey(contract, dealKey(dealId)))).entries[0];
  return e ? parseHdDeal((e.val as any).contractData.val as xdr.ScVal) : undefined;
}
const termsOf = (d: NonNullable<Awaited<ReturnType<typeof readHd>>>, dealId: bigint) => ({
  contract,
  dealId,
  seller: d.seller,
  buyer: d.buyer,
  thirdParty: report.accounts.thirdParty,
  token: d.token,
  amount: d.amount,
  claimDeadlineLedger: d.claimDeadlineLedger,
});
const NETWORK_ID = networkId(network.passphrase);

// Deal A: the 225 public proofs, against what the ledger stores.
const z = await createZkcp();
const vkey = JSON.parse(vkeyBytes.toString('utf8'));
const A = report.deals.A;
const dealA = await readHd(1n);
if (!dealA) check('deal A present on chain', false, 'archived or testnet reset');
else {
  const offer = JSON.parse(gunzipSync(readFileSync(join(PROTO_ROOT, A.offerFile))).toString('utf8')) as HdOffer;
  const preview = decodePngRgb(readFileSync(join(PROTO_ROOT, A.previewFile)));
  check('deal A: on-chain terms = recorded (seller, agency, native XLM, price, deadline)', dealA.seller === report.accounts.amara && dealA.buyer === report.accounts.agency && dealA.token === NATIVE_SAC && dealA.amount.toString() === A.amountStroops && dealA.claimDeadlineLedger === A.claimDeadlineLedger);
  check('deal A: 225 tiles on chain, 1920×1080 geometry in the offer', dealA.tileCount === 225 && JSON.stringify(offer.geometry) === JSON.stringify(HD_1080P));
  const t0 = performance.now();
  const v = await verifyHdOffer(z, vkey, offer, {
    buyerPk: [BigInt(offer.buyerPk[0]!), BigInt(offer.buyerPk[1]!)],
    networkId: NETWORK_ID,
    offerBinding: offerBinding(termsOf(dealA, 1n)),
    geometry: HD_1080P,
    preview: preview.rgb,
  });
  check('deal A: 225 tiles in place, ciphertexts match, preview PNG = proven preview, 225 Groth16 proofs verify, every proof carries the sale binding recomputed from the ledger', v.ok, v.ok ? `${((performance.now() - t0) / 1000).toFixed(1)} s` : v.reason);
  if (v.ok) {
    check('deal A: on-chain sale binding = the proofs’ (network id, contract, deal, terms, manifest)', dealA.saleBinding.toString('hex') === hex32(v.saleBinding));
    check('deal A: on-chain manifest root = manifest recomputed from the offer', dealA.manifestRoot.equals(v.manifestRoot));
    check('deal A: on-chain key lock = the proofs’ key lock', dealA.keyLock === v.keyLock);
  }
  check('deal A: sealed for the recorded agency key', offer.buyerPk.join() === A.agencyBabyJubjubPk.join());
  check('deal A: Claimed, Poseidon(published key) = key lock (circomlib)', dealA.state === 'Claimed' && dealA.keySecret !== undefined && z.keyLock(dealA.keySecret) === dealA.keyLock, dealA.state);
  check('deal A: lock before the claim deadline, reveal deadline = lock + 720, paid within it', A.lock.ledger <= dealA.claimDeadlineLedger && dealA.revealDeadlineLedger === A.lock.ledger + 720 && A.claim.ledger <= dealA.revealDeadlineLedger!, `lock ${A.lock.ledger}, claim ${A.claim.ledger}`);
}

// Deal B: distinct sale, refunded, key never published.
const B = report.deals.B;
const dealB = await readHd(2n);
check('deal B: Refunded, no key secret on chain', dealB?.state === 'Refunded' && dealB.keySecret === undefined, dealB?.state ?? 'missing');
if (dealB) {
  check('deal B: other release lock and manifest than A (no reuse between sales)', dealB.keyLock.toString() === B.keyLock && dealB.keyLock !== dealA?.keyLock && dealB.manifestRoot.toString('hex') === B.manifestRoot && B.manifestRoot !== A.manifestRoot);
  check('deal B: on-chain sale binding = recorded binding of its (unpublished) proofs', dealB.saleBinding.toString('hex') === hex32(BigInt(B.saleBinding)));
}
check('escrow SAC balance is 0', (await sacBalance(S, NATIVE_SAC, contract)) === 0n);

// Refusals that can still be replayed today (simulations, nothing signed or sent).
const refuse = async (label: string, fn: string, args: xdr.ScVal[], code: number) => {
  try {
    const r = await net.refusal(report.accounts.thirdParty, contract, fn, args, label);
    check(`simulation refused: ${label}`, !r.ok && r.contractError === code, r.contractError ?? r.error);
  } catch (e) {
    check(`simulation refused: ${label}`, false, `source account unavailable (${(e as Error).message.slice(0, 80)})`);
  }
};
await refuse('claim A again with the public key', 'claim', [toArgs.u64(1n), toArgs.fr(BigInt(A.keySecretPublishedOnChain))], 10);
await refuse('refund B twice', 'refund', [toArgs.u64(2n)], 10);
await refuse('claim B with a random key', 'claim', [toArgs.u64(2n), toArgs.fr(z.randomFieldElement())], 10);

console.log(`
Limits (checked off chain or not at all):
- The 225 proofs are verified here, off chain; the contract never runs Groth16 for HD. It stores the manifest
  root, key lock and sale binding the agency verified, and pays only for Poseidon(key) = key lock.
- That the decrypted RGB equals the original (SHA-256 ${A.decryption?.rgbSha256?.slice(0, 16)}…) is attested by the
  run report: decrypting needs the agency's Baby Jubjub key, which no public verifier has.
- Trust in the tile circuit's phase-2 setup (one contribution) and classical (non post-quantum) confidentiality.`);
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks pass`);
await (globalThis as { curve_bn128?: { terminate(): Promise<void> } }).curve_bn128?.terminate();
process.exit(failed.length ? 1 : 0);
