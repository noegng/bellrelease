// Records one small testnet sale in which the buyer asks for a refund AFTER the agreed deadline and is refused,
// because the seller paused refunds before it. The refused refund is a signed transaction on the ledger.
//
//   node scripts/refund-pause.ts photo.png        about 15 minutes, most of it waiting for the deadline
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Keypair, Operation, SorobanDataBuilder, TransactionBuilder, rpc, scValToNative } from '@stellar/stellar-sdk';
import { offerBinding, type SaleTerms } from '../src/binding.ts';
import { CLAIM_RESOURCES, buildClaimTx, claimFootprint } from '../src/chain.ts';
import { verifyHdOffer } from '../src/hd/buyer.ts';
import { claimFee } from '../src/hd/claim-fee.ts';
import { fundingDecision, hdFundArgs, readHdDeal } from '../src/hd/escrow.ts';
import { createHdOffer } from '../src/hd/offer.ts';
import { parseFitTarget } from '../src/hd/photo.ts';
import { poolConcurrency, poolFromEnv, startPool } from '../src/hd/pool.ts';
import { networkId } from '../src/hd/sale.ts';
import { BUILD_DIR, FIXTURES_DIR, OUT_DIR, PROTO_ROOT } from '../src/paths.ts';
import { sellerStep } from '../src/seller.ts';
import { NATIVE_SAC, PASSPHRASE, RecordingRpc, contractCode, toArgs, type TxRecord } from '../src/testnet.ts';
import { createZkcp } from '../src/zkcp.ts';
import { prepareFittedPhotoWithFallback } from './hd-run.ts';

const REVEAL_SAFETY = 60;
/** Short, so the run waits minutes instead of an hour. The contract requires at least 120 when funding. */
const CLAIM_WINDOW = 140;

const [photoPath] = process.argv.slice(2);
if (!photoPath) throw new Error('Usage: node scripts/refund-pause.ts photo.png');
const recorded = JSON.parse(readFileSync(join(PROTO_ROOT, 'deployments/hd-testnet.json'), 'utf8')) as { contract: { id: string; wasmSha256: string } };
const contract = recorded.contract.id;
const net = new RecordingRpc();
const z = await createZkcp();

function must(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
const included = (tx: TxRecord, status: 'SUCCESS' | 'FAILED') => {
  must(tx.status === status && tx.ledger, `${tx.label}: expected ${status}, got ${tx.status} ${tx.hash}`);
  console.log(`${tx.label}: ${tx.status} at ledger ${tx.ledger} ${tx.explorer}`);
  return { hash: tx.hash, ledger: tx.ledger };
};
async function fundedAccount(): Promise<Keypair> {
  const account = Keypair.random();
  const { friendbotUrl } = await net.server.getNetwork();
  const res = await fetch(`${friendbotUrl}?addr=${account.publicKey()}`);
  must(res.ok, `Friendbot answered HTTP ${res.status}`);
  return account;
}

const deployed = await contractCode(net.server, contract);
must(deployed.codeLive && deployed.wasmHash === recorded.contract.wasmSha256, 'the escrow does not run the published code');
const wasmHash = Buffer.from(deployed.wasmHash, 'hex');
const [seller, buyer] = await Promise.all([fundedAccount(), fundedAccount()]);
const photoKey = z.newKeyPair();

const dir = join(OUT_DIR, 'refund-pause', String(Date.now()));
mkdirSync(dir, { recursive: true, mode: 0o700 });
const { validated: photo } = prepareFittedPhotoWithFallback(resolve(process.env.INIT_CWD ?? process.cwd(), photoPath), parseFitTarget('quick'), dir);
const tile = join(BUILD_DIR, 'zkcp_tile_128x72');
const pool = poolFromEnv(join(tile, 'zkcp_tile_128x72_js', 'zkcp_tile_128x72.wasm'), join(tile, 'zkcp_tile_128x72_final.zkey'));
const provers = await startPool(pool);
const terms: SaleTerms = {
  contract,
  dealId: randomBytes(8).readBigUInt64BE(),
  seller: seller.publicKey(),
  buyer: buyer.publicKey(),
  token: NATIVE_SAC,
  amount: 50_000_000n,
  claimDeadlineLedger: (await net.latestLedger()) + CLAIM_WINDOW,
};
const made = await createHdOffer(z, photo.rgb, photo.geometry, photoKey.pk, networkId(PASSPHRASE), offerBinding(terms), { prove: provers.prove, concurrency: poolConcurrency(pool) });
provers.close();
// Testnet keys, kept in the gitignored out/ folder in case the run stops halfway.
writeFileSync(join(dir, 'secret.json'), JSON.stringify({ seller: seller.secret(), buyer: buyer.secret(), keySecret: made.keySecret.toString(), dealId: terms.dealId.toString() }), { mode: 0o600 });

const vkey: unknown = JSON.parse(readFileSync(join(FIXTURES_DIR, 'hd-vkey.json'), 'utf8'));
const check = await verifyHdOffer(z, vkey, made.offer, { buyerPk: photoKey.pk, networkId: networkId(PASSPHRASE), offerBinding: offerBinding(terms), geometry: photo.geometry, preview: made.preview });
must(check.ok, 'the buyer refuses this offer');
const fundTx = await net.build(terms.buyer, net.call(contract, 'fund_hd', ...hdFundArgs(terms, check)));
const { rec, sim } = await net.simulate(fundTx, 'fund_hd');
must(rec.ok && rpc.Api.isSimulationSuccess(sim), `fund_hd refused: ${rec.error}`);
must(fundingDecision(check, sim.result && Buffer.from(scValToNative(sim.result.retval) as Buffer)).sign, 'the contract computes another sale binding');
const prepared = rpc.assembleTransaction(fundTx, sim).build();
prepared.sign(buyer);
const fund = included(await net.send(prepared, 'fund', terms.buyer), 'SUCCESS');
const lock = included((await net.invoke(seller, net.call(contract, 'lock_claim', toArgs.u64(terms.dealId)), 'lock')).tx, 'SUCCESS');

await net.waitForLedger(terms.claimDeadlineLedger + 2, console.log);

// Simulation would refuse too, so the footprint is written by hand: everything a successful refund touches.
const target = { contract, dealId: terms.dealId, token: NATIVE_SAC, wasmHash };
const footprint = claimFootprint({ ...target, seller: terms.buyer });
const refundTx = new TransactionBuilder(await net.server.getAccount(terms.buyer), { fee: '10000', networkPassphrase: PASSPHRASE })
  .addOperation(Operation.invokeContractFunction({ contract, function: 'refund', args: [toArgs.u64(terms.dealId)] }))
  .setSorobanData(
    new SorobanDataBuilder()
      .setFootprint(footprint.readOnly, footprint.readWrite)
      .setResources(CLAIM_RESOURCES.instructions, CLAIM_RESOURCES.diskReadBytes, CLAIM_RESOURCES.writeBytes)
      .setResourceFee(CLAIM_RESOURCES.resourceFee)
      .build(),
  )
  .setTimeout(300)
  .build();
const refusal = await net.refusal(terms.buyer, contract, 'refund', [toArgs.u64(terms.dealId)], 'refund after the deadline');
must(!refusal.ok && refusal.contractError === 13, `expected ClaimWindowOpen (#13), got ${refusal.contractError ?? refusal.error}`);
refundTx.sign(buyer);
const refusedRefund = included(await net.send(refundTx, 'refund after the deadline', terms.buyer), 'FAILED');
must(refusedRefund.ledger > terms.claimDeadlineLedger, 'the refund was refused before the deadline');

const deal = await readHdDeal(net.server, contract, terms.dealId);
must(deal && sellerStep(deal, terms, check.keyLock, deal.ledger, REVEAL_SAFETY).step === 'reveal', 'not safe to publish the key');
const fee = await claimFee(net, contract, terms.seller, terms.buyer);
must(fee.ok, `key kept private: ${fee.ok ? '' : fee.reason}`);
const claimTx = buildClaimTx({
  ...target,
  seller: terms.seller,
  source: await net.server.getAccount(terms.seller),
  passphrase: PASSPHRASE,
  keySecret: made.keySecret,
  maxLedger: deal.revealDeadlineLedger!,
  inclusionFee: 10_000,
  resources: { ...CLAIM_RESOURCES, resourceFee: fee.resourceFee },
});
claimTx.sign(seller);
const claim = included(await net.send(claimTx, 'claim', terms.seller), 'SUCCESS');

const record = {
  note: 'Stellar TESTNET. One script played both sides. The buyer asked for a refund after the agreed deadline and was refused, because the seller had paused refunds. The seller was then paid.',
  command: 'node scripts/refund-pause.ts',
  dealId: terms.dealId.toString(),
  seller: terms.seller,
  buyer: terms.buyer,
  amountStroops: terms.amount.toString(),
  claimDeadlineLedger: terms.claimDeadlineLedger,
  transactions: { fund, lock, refusedRefund: { ...refusedRefund, contractError: refusal.contractError }, claim },
};
writeFileSync(join(PROTO_ROOT, 'deployments/refund-pause.json'), JSON.stringify(record, null, 2) + '\n');
console.log('Recorded in deployments/refund-pause.json');
await (globalThis as { curve_bn128?: { terminate(): Promise<void> } }).curve_bn128?.terminate();
process.exit(0);
