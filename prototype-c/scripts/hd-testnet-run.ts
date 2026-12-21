// HD sale on Stellar TESTNET: the real 1920×1080 photo sold as 225 tile proofs through the isolated HD escrow
// (contract-hd/, new instance; the 128×72 deployment is not touched). Ephemeral Friendbot accounts.
//
//   deploy contract-hd → deal B: fresh 225-tile offer, verified, funded, never locked nor revealed → refunded
//   → deal C: 1 XLM public canary (secret public by design) to check the hand-built claim footprint
//   → deal A: fresh 225-tile offer, agency verifies every proof, simulates fund_hd and signs only if the
//     returned sale binding is the one its proofs carry → seller locks (no secret) → refusals → reveal
//     without simulation → agency reads the key from the ledger, decrypts 225 tiles, identical RGB.
//
// Every secret (Stellar seeds, Baby Jubjub keys, key secrets of A and B, ephemeral keys) lives only in this
// process. Public results go to deployments/hd-*; the report is scanned for secrets before it is written.
//   node scripts/hd-testnet-run.ts            (needs out/hd/aldrin-1920x1080.png, the tile zkey, the wasm)
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { Address, Keypair, Operation, rpc, scValToNative, xdr } from '@stellar/stellar-sdk';
import { offerBinding, type DealTerms } from '../src/binding.ts';
import { CLAIM_RESOURCES, buildClaimTx, bytes32, claimFootprint, contractDataKey, dealKey, instanceKey } from '../src/chain.ts';
import { openHdOffer, verifyHdOffer, type HdExpect } from '../src/hd/buyer.ts';
import { fundingDecision, hdFundArgs, parseHdDeal, type VerifiedHd } from '../src/hd/escrow.ts';
import { createHdOffer, type HdOffer } from '../src/hd/offer.ts';
import { poolConcurrency, poolFromEnv, startPool } from '../src/hd/pool.ts';
import { networkId } from '../src/hd/sale.ts';
import { HD_1080P } from '../src/hd/tiles.ts';
import { decodePngRgb } from '../src/png.ts';
import { BUILD_DIR, FIXTURES_DIR, OUT_DIR, PROTO_ROOT } from '../src/paths.ts';
import { sellerStep } from '../src/seller.ts';
import {
  NATIVE_SAC,
  PASSPHRASE,
  RPC_URL,
  RecordingRpc,
  contractCode,
  contractEvents,
  explorerContract,
  rawRpc,
  rawTransaction,
  sacBalance,
  toArgs,
  xlmBalance,
  type SimRecord,
  type TxRecord,
} from '../src/testnet.ts';
import { createZkcp, type KeyPair } from '../src/zkcp.ts';
import { encodePng } from '../../scripts/lib/png.ts';

const WASM = join(PROTO_ROOT, 'contract-hd/target/wasm32v1-none/release/bellrelease_zkcp_hd.wasm');
const OUT = join(PROTO_ROOT, 'deployments');
const TILE = join(BUILD_DIR, 'zkcp_tile_128x72');
const PHOTO = process.env.HD_PHOTO ?? join(OUT_DIR, 'hd', 'aldrin-1920x1080.png');
// Proving 225 tiles takes ≈ 10 min ≈ 110 ledgers here; deadlines leave room for twice that.
const CLAIM_WINDOW = { A: 520, B: 330, C: 140 };
const SAFETY = 60;
const AMOUNT = { A: 250_000_000n, B: 100_000_000n, C: 10_000_000n };
const DEAL = { A: 1n, B: 2n, C: 3n };
const E = { DealExists: 3, KeyLockUsed: 4, NotFunded: 10, ClaimWindowClosed: 11, WrongKey: 12, ClaimWindowOpen: 13 } as const;

const log = (s: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${s}`);
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
function must(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const net = new RecordingRpc();
const S = net.server;
const z = await createZkcp();
const vkeyBytes = readFileSync(join(FIXTURES_DIR, 'hd-vkey.json'));
const vkey = JSON.parse(vkeyBytes.toString('utf8'));
const png = readFileSync(PHOTO);
const photo = decodePngRgb(png);
must(photo.width === 1920 && photo.height === 1080, 'expected the 1920×1080 photo');
const pool = poolFromEnv(join(TILE, 'zkcp_tile_128x72_js', 'zkcp_tile_128x72.wasm'), join(TILE, 'zkcp_tile_128x72_final.zkey'));

// ------------------------------------------------------------------ 0. network, accounts
const network = await rawRpc('getNetwork');
const version = await rawRpc('getVersionInfo');
must(network.passphrase === PASSPHRASE, `not testnet: ${network.passphrase}`);
must(network.protocolVersion === 30, `expected protocol 30, got ${network.protocolVersion}`);
const NETWORK_ID = networkId(network.passphrase);
log(`testnet, protocol ${network.protocolVersion}, RPC ${version.version}`);

const keys = { deployer: Keypair.random(), amara: Keypair.random(), agency: Keypair.random(), thirdParty: Keypair.random() };
const pub = Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, v.publicKey()])) as Record<keyof typeof keys, string>;
for (const [name, kp] of Object.entries(keys)) {
  const r = await fetch(`${network.friendbotUrl ?? 'https://friendbot.stellar.org/'}?addr=${kp.publicKey()}`);
  must(r.ok, `friendbot ${name}: ${r.status}`);
}
log('Friendbot funded 4 ephemeral accounts');
let contractId = '';
const balances = async () => ({
  amara: (await xlmBalance(S, pub.amara)).toString(),
  agency: (await xlmBalance(S, pub.agency)).toString(),
  thirdParty: (await xlmBalance(S, pub.thirdParty)).toString(),
  escrow: contractId ? (await sacBalance(S, NATIVE_SAC, contractId)).toString() : '0',
  ledger: await net.latestLedger(),
});
const balanceLog: Record<string, Awaited<ReturnType<typeof balances>>> = { start: await balances() };

// ------------------------------------------------------------------ 1. deploy the HD escrow
const wasm = readFileSync(WASM);
const wasmHash = sha256(wasm);
must((await S.getLedgerEntries(instanceKey(NATIVE_SAC))).entries.length === 1, 'native SAC not deployed on testnet');
const upload = await net.invoke(keys.deployer, Operation.uploadContractWasm({ wasm }), 'upload HD wasm');
must(upload.tx.status === 'SUCCESS', `upload: ${upload.tx.status}`);
const create = await net.invoke(
  keys.deployer,
  Operation.createCustomContract({ address: Address.fromString(pub.deployer), wasmHash: Buffer.from(wasmHash, 'hex'), salt: randomBytes(32) }),
  'create HD contract',
);
must(create.tx.status === 'SUCCESS', `create: ${create.tx.status}`);
contractId = create.tx.returnValue as string;
const deployed = await contractCode(S, contractId);
must(deployed.wasmHash === wasmHash && deployed.codeLive, 'deployed wasm hash differs from the local build');
const startLedger = upload.tx.ledger!;
const vkSim = await net.simulate(await net.build(pub.thirdParty, net.call(contractId, 'hd_vk_sha256')), 'hd_vk_sha256');
const onChainVk = Buffer.from(scValToNative((vkSim.sim as rpc.Api.SimulateTransactionSuccessResponse).result!.retval) as Buffer).toString('hex');
must(onChainVk === sha256(vkeyBytes), `contract expects another tile verification key: ${onChainVk}`);
log(`HD contract ${contractId} (wasm ${wasmHash.slice(0, 12)}…), tile vkey ${onChainVk.slice(0, 12)}…`);

// ------------------------------------------------------------------ helpers per deal
interface Sale {
  name: 'A' | 'B';
  terms: DealTerms;
  agencyKey: KeyPair;
  offer: HdOffer;
  preview: Uint8Array;
  keySecret: bigint;
  check: VerifiedHd;
  prove: { wallSeconds: number; proverPeakRssMiB: number; tileSecondsMedian: number };
  verifySeconds: number;
  fund?: TxRecord;
  fundSim?: SimRecord;
}

const termsFor = async (name: keyof typeof DEAL): Promise<DealTerms> => ({
  contract: contractId,
  dealId: DEAL[name],
  seller: pub.amara,
  buyer: pub.agency,
  thirdParty: pub.thirdParty,
  token: NATIVE_SAC,
  amount: AMOUNT[name],
  claimDeadlineLedger: (await net.latestLedger()) + CLAIM_WINDOW[name],
});
const expectFor = (s: Pick<Sale, 'agencyKey' | 'terms' | 'preview'>): HdExpect => ({
  buyerPk: s.agencyKey.pk,
  networkId: NETWORK_ID,
  offerBinding: offerBinding(s.terms),
  geometry: HD_1080P,
  preview: s.preview,
});

/** Seller proves a fresh 225-tile offer for these terms; the agency verifies all of it before anything else. */
async function proveAndVerify(name: Sale['name']): Promise<Sale> {
  const agencyKey = z.newKeyPair();
  const terms = await termsFor(name);
  log(`deal ${name}: proving 225 tiles for deadline ledger ${terms.claimDeadlineLedger} (${pool.mode} prover)…`);
  const t0 = performance.now();
  const provers = await startPool(pool);
  const made = await createHdOffer(z, photo.rgb, HD_1080P, agencyKey.pk, NETWORK_ID, offerBinding(terms), { prove: provers.prove, concurrency: poolConcurrency(pool) });
  provers.close();
  const ms = [...provers.stats.tileMs].sort((a, b) => a - b);
  const prove = { wallSeconds: +((performance.now() - t0) / 1000).toFixed(1), proverPeakRssMiB: provers.stats.poolPeakRssMiB, tileSecondsMedian: +(ms[ms.length >> 1]! / 1000).toFixed(2) };
  const t1 = performance.now();
  const check = await verifyHdOffer(z, vkey, made.offer, expectFor({ agencyKey, terms, preview: made.preview }));
  must(check.ok, `deal ${name}: agency rejects the offer: ${!check.ok && check.reason}`);
  const verifySeconds = +((performance.now() - t1) / 1000).toFixed(2);
  log(`deal ${name}: 225 proofs in ${prove.wallSeconds} s, agency verified all of them in ${verifySeconds} s`);
  return { name, terms, agencyKey, offer: made.offer, preview: made.preview, keySecret: made.keySecret, check, prove, verifySeconds };
}

/** Agency: simulate fund_hd, compare the returned sale binding with its verified proofs, then sign. */
async function fundHd(s: Sale): Promise<void> {
  const tx = await net.build(pub.agency, net.call(contractId, 'fund_hd', ...hdFundArgs(s.terms, s.check)));
  const { rec, sim } = await net.simulate(tx, `simulate fund_hd deal ${s.name}`);
  must(rec.ok, `fund_hd ${s.name} simulation refused: ${rec.error}`);
  const returned = Buffer.from(scValToNative((sim as rpc.Api.SimulateTransactionSuccessResponse).result!.retval) as Buffer);
  const decision = fundingDecision(s.check, returned);
  must(decision.sign, `agency refuses to sign deal ${s.name}: ${!decision.sign && decision.reason}`);
  const prepared = rpc.assembleTransaction(tx, sim).build();
  prepared.sign(keys.agency);
  s.fund = await net.send(prepared, `agency funds HD deal ${s.name}`, pub.agency);
  s.fundSim = rec;
  must(s.fund.status === 'SUCCESS', `fund_hd ${s.name}: ${JSON.stringify(s.fund)}`);
  const d = await readHd(s.terms.dealId);
  must(d.state === 'Funded' && d.saleBinding.equals(bytes32(s.check.saleBinding)) && d.manifestRoot.equals(s.check.manifestRoot) && d.keyLock === s.check.keyLock && d.tileCount === 225, `deal ${s.name} stored differently`);
  log(`deal ${s.name}: funded ${Number(s.terms.amount) / 1e7} XLM, on-chain sale binding = proofs' (${returned.toString('hex').slice(0, 12)}…)`);
}

async function readHd(dealId: bigint) {
  const res = await S.getLedgerEntries(contractDataKey(contractId, dealKey(dealId)));
  const e = res.entries[0];
  must(e, `deal ${dealId} missing`);
  return { ...parseHdDeal((e.val as any).contractData.val as xdr.ScVal), ledger: res.latestLedger };
}

const refusals: (SimRecord & { kind: 'simulation'; expected: string })[] = [];
const expectRefusal = async (source: string, fn: string, args: xdr.ScVal[], label: string, expected: number | 'auth', authMode?: 'enforce') => {
  const r = await net.refusal(source, contractId, fn, args, label, authMode);
  const ok = !r.ok && (expected === 'auth' ? r.contractError === undefined && /auth/i.test(r.error ?? '') : r.contractError === expected);
  must(ok, `${label}: expected ${expected}, observed ${JSON.stringify(r)}`);
  refusals.push({ ...r, kind: 'simulation', expected: String(expected) });
  log(`  refused (simulation) ${label} → ${r.contractError ?? r.error}`);
};

// ------------------------------------------------------------------ 2. deal B: verified, funded, never revealed
const B = await proveAndVerify('B');
await fundHd(B);

// ------------------------------------------------------------------ 3. deal A: the sale
const A = await proveAndVerify('A');
const offerRefusals: Record<string, string> = {};
{
  // Local refusals on the real offer A, before signing anything.
  const reason = async (o: HdOffer, e: HdExpect) => {
    const r = await verifyHdOffer(z, vkey, o, e);
    return r.ok ? 'ok' : r.reason;
  };
  const e = expectFor(A);
  const swapped = [...A.offer.tiles];
  [swapped[17], swapped[18]] = [swapped[18]!, swapped[17]!];
  const retouched = new Uint8Array(A.preview);
  const px = (60 * 240 + 120) * 3;
  retouched[px] = A.preview[px]! ^ 1;
  Object.assign(offerRefusals, {
    offerAForDealBTerms: await reason(A.offer, { ...e, offerBinding: offerBinding(B.terms) }),
    offerBForDealATerms: await reason(B.offer, { ...e, preview: B.preview }),
    otherNetwork: await reason(A.offer, { ...e, networkId: networkId('Public Global Stellar Network ; September 2015') }),
    otherContract: await reason(A.offer, { ...e, offerBinding: offerBinding({ ...A.terms, contract: 'CDAMK6EQSNI6QK42TTL7PGEXFO5VRSJI2KY357ZV5XBJ62HPXDYY7GPA' }) }),
    swappedTiles17and18: await reason({ ...A.offer, tiles: swapped }, e),
    previewOnePixelChanged: await reason(A.offer, { ...e, preview: retouched }),
    otherAgency: await reason(A.offer, { ...e, buyerPk: z.newKeyPair().pk }),
  });
  for (const [k, v] of Object.entries(offerRefusals)) must(v !== 'ok', `offer refusal ${k} accepted`);
  log(`deal A: ${Object.keys(offerRefusals).length} local refusals on the real offer`);
}
// The agency would not sign a fund_hd whose returned binding differs (here: a price changed by one stroop).
const wrongPrice = await net.simulate(
  await net.build(pub.agency, net.call(contractId, 'fund_hd', ...hdFundArgs({ ...A.terms, amount: A.terms.amount + 1n }, A.check))),
  'simulate fund_hd deal A with the price + 1 stroop',
);
must(wrongPrice.rec.ok, 'wrong-price simulation should run');
const wrongPriceDecision = fundingDecision(A.check, Buffer.from(scValToNative((wrongPrice.sim as rpc.Api.SimulateTransactionSuccessResponse).result!.retval) as Buffer));
must(!wrongPriceDecision.sign, 'agency would sign a funding that differs from the verified offer');
log(`deal A: agency refuses to sign a price + 1 stroop funding (${!wrongPriceDecision.sign && wrongPriceDecision.reason})`);
await fundHd(A);

// ------------------------------------------------------------------ 4. deal C: public canary for the claim footprint
const C = { keySecret: z.randomFieldElement(), terms: await termsFor('C') };
const cCheck: VerifiedHd = { ok: true, keyLock: z.keyLock(C.keySecret), manifestRoot: createHash('sha256').update('bellrelease-c:hd-canary').digest(), saleBinding: 0n, tileCount: 1 };
const cFund = await net.invoke(keys.agency, net.call(contractId, 'fund_hd', ...hdFundArgs(C.terms, cCheck)), 'fund canary C (no photo, secret public by design)');
must(cFund.tx.status === 'SUCCESS', `canary fund: ${JSON.stringify(cFund.tx)}`);
const canaryTx = await net.build(pub.amara, net.call(contractId, 'claim', toArgs.u64(DEAL.C), toArgs.fr(C.keySecret)));
const canarySim = await net.simulate(canaryTx, 'canary claim C (secret public by design)');
must(canarySim.rec.ok, `canary claim simulation failed: ${canarySim.rec.error}`);
const builtFp = claimFootprint({ contract: contractId, dealId: DEAL.C, token: NATIVE_SAC, seller: pub.amara, wasmHash: Buffer.from(wasmHash, 'hex') });
const fpMatch =
  JSON.stringify(builtFp.readOnly.map((k) => k.toXDR('base64')).sort()) === JSON.stringify(canarySim.rec.footprint!.readOnly) &&
  JSON.stringify(builtFp.readWrite.map((k) => k.toXDR('base64')).sort()) === JSON.stringify(canarySim.rec.footprint!.readWrite);
must(fpMatch, `hand-built claim footprint differs from the simulated one: ${JSON.stringify(canarySim.rec.footprint)}`);
const c = canarySim.rec;
const resourcesCover =
  c.instructions! * 2 <= CLAIM_RESOURCES.instructions &&
  c.diskReadBytes! * 2 <= CLAIM_RESOURCES.diskReadBytes &&
  c.writeBytes! * 2 <= CLAIM_RESOURCES.writeBytes &&
  Number(c.minResourceFee) * 2 <= CLAIM_RESOURCES.resourceFee;
must(resourcesCover, `default claim resources do not cover 2x the canary: ${JSON.stringify(c)}`);
const canaryPrepared = rpc.assembleTransaction(canaryTx, canarySim.sim).build();
canaryPrepared.sign(keys.amara);
const canaryClaim = await net.send(canaryPrepared, 'canary claim C', pub.amara);
must(canaryClaim.status === 'SUCCESS', `canary claim: ${JSON.stringify(canaryClaim)}`);
log(`canary C: footprint identical, ${c.instructions} instructions, claimed`);

// ------------------------------------------------------------------ 5. seller locks A (no secret), refusals
const secretA = bytes32(A.keySecret);
const secretB = bytes32(B.keySecret);
let observed = await readHd(DEAL.A);
const step1 = sellerStep(observed, A.terms, A.check.keyLock, observed.ledger, SAFETY);
must(step1.step === 'lock', `seller step before lock: ${JSON.stringify(step1)}`);
const lockA = await net.invoke(keys.amara, net.call(contractId, 'lock_claim', toArgs.u64(DEAL.A)), 'seller locks deal A (no secret)');
must(lockA.tx.status === 'SUCCESS', `lock A: ${JSON.stringify(lockA.tx)}`);
observed = await readHd(DEAL.A);
must(observed.state === 'ClaimLocked', 'deal A not ClaimLocked');
log(`deal A: lock final in ledger ${lockA.tx.ledger}, reveal deadline ${observed.revealDeadlineLedger}`);

await expectRefusal(pub.agency, 'fund_hd', hdFundArgs(A.terms, A.check), 'fund deal A again (same id)', E.DealExists);
await expectRefusal(pub.agency, 'fund_hd', hdFundArgs({ ...A.terms, dealId: 99n }, A.check), 'fund another deal with A’s release lock', E.KeyLockUsed);
await expectRefusal(pub.agency, 'fund_hd', hdFundArgs({ ...B.terms, dealId: 98n }, B.check), 'fund another deal with B’s release lock', E.KeyLockUsed);
await expectRefusal(pub.agency, 'refund', [toArgs.u64(DEAL.A)], 'agency refunds A before the deadline', E.ClaimWindowOpen);
await expectRefusal(pub.amara, 'lock_claim', [toArgs.u64(DEAL.A)], 'seller locks A a second time', E.NotFunded);
await expectRefusal(pub.agency, 'lock_claim', [toArgs.u64(DEAL.B)], 'agency locks B without the seller signature', 'auth', 'enforce');
await expectRefusal(pub.thirdParty, 'claim', [toArgs.u64(DEAL.A), toArgs.fr(42n)], 'claim A with a wrong key', E.WrongKey);

// ------------------------------------------------------------------ 6. reveal A without simulation
observed = await readHd(DEAL.A);
const preReveal = {
  ledger: observed.ledger,
  sellerStep: sellerStep(observed, A.terms, A.check.keyLock, observed.ledger, SAFETY),
  lockFinal: lockA.tx.status === 'SUCCESS',
  revealDeadline: observed.revealDeadlineLedger!,
  ledgersOfMargin: observed.revealDeadlineLedger! - observed.ledger,
  onChainSaleBindingIsTheProofs: observed.saleBinding.equals(bytes32(A.check.saleBinding)),
  deployedWasmIsLocalBuild: (await contractCode(S, contractId)).wasmHash === wasmHash,
  escrowHoldsPrice: (await sacBalance(S, NATIVE_SAC, contractId)) >= A.terms.amount,
  footprintMatchesCanarySimulation: fpMatch,
  resourcesCover2xCanary: resourcesCover,
  secretAInAnyRequestSoFar: net.sentBytes(secretA).length,
};
must(preReveal.sellerStep.step === 'reveal', `seller guard: ${JSON.stringify(preReveal.sellerStep)}`);
must(preReveal.onChainSaleBindingIsTheProofs && preReveal.deployedWasmIsLocalBuild && preReveal.escrowHoldsPrice && preReveal.secretAInAnyRequestSoFar === 0, `pre-disclosure: ${JSON.stringify(preReveal)}`);
const requestsBeforeReveal = net.outgoing.length;
const claimA = buildClaimTx({
  source: await S.getAccount(pub.amara),
  passphrase: PASSPHRASE,
  contract: contractId,
  dealId: DEAL.A,
  keySecret: A.keySecret,
  token: NATIVE_SAC,
  seller: pub.amara,
  wasmHash: Buffer.from(wasmHash, 'hex'),
  maxLedger: preReveal.revealDeadline,
  inclusionFee: 10_000,
  resources: CLAIM_RESOURCES,
});
claimA.sign(keys.amara);
log(`deal A: pre-disclosure checks pass, ${preReveal.ledgersOfMargin} ledgers of margin → revealing`);
const claimTx = await net.send(claimA, 'claim A (hand-built footprint, no simulation)', pub.amara);
must(claimTx.status === 'SUCCESS', `claim A: ${JSON.stringify(claimTx)}`);
const secretARequests = net.outgoing.map((o, i) => ({ i, o })).filter(({ o }) => Buffer.from(o.xdr, 'base64').includes(secretA));
must(secretARequests.every(({ i }) => i >= requestsBeforeReveal), 'secret A left the process before the reveal decision');
log(`deal A: claimed in ledger ${claimTx.ledger}`);

// ------------------------------------------------------------------ 7. agency: key from the ledger → 225 tiles → identical RGB
const dealA = await readHd(DEAL.A);
must(dealA.state === 'Claimed' && dealA.keySecret !== undefined, 'deal A not claimed');
let t0 = performance.now();
const recovered = openHdOffer(z, A.offer, dealA.keySecret, A.agencyKey.sk);
const decryptSeconds = +((performance.now() - t0) / 1000).toFixed(2);
const decryption = {
  keySecretSource: 'getLedgerEntries(deal A).key_secret',
  decryptSeconds,
  bytes: recovered.length,
  rgbSha256: sha256(recovered),
  originalRgbSha256: sha256(photo.rgb),
  identicalRgb: Buffer.from(recovered).equals(Buffer.from(photo.rgb)),
  otherAgencyKeyFails: (() => {
    try {
      openHdOffer(z, A.offer, dealA.keySecret!, z.newKeyPair().sk);
      return false;
    } catch {
      return true;
    }
  })(),
};
must(decryption.identicalRgb && decryption.otherAgencyKeyFails, `decryption: ${JSON.stringify(decryption)}`);
mkdirSync(join(OUT_DIR, 'hd'), { recursive: true });
writeFileSync(join(OUT_DIR, 'hd', 'testnet-decrypted-1920x1080.png'), encodePng(1920, 1080, recovered));
log(`agency: 6 220 800 RGB bytes identical to the original (${decryption.rgbSha256.slice(0, 12)}…)`);
await expectRefusal(pub.thirdParty, 'claim', [toArgs.u64(DEAL.A), toArgs.fr(A.keySecret)], 'replay claim A after payment (key public)', E.NotFunded);
await expectRefusal(pub.agency, 'refund', [toArgs.u64(DEAL.A)], 'refund A after payment', E.NotFunded);

// ------------------------------------------------------------------ 8. deal B expires: refund, key never disclosed
await net.waitForLedger(B.terms.claimDeadlineLedger + 1, log);
await expectRefusal(pub.amara, 'lock_claim', [toArgs.u64(DEAL.B)], 'seller locks B after its claim deadline', E.ClaimWindowClosed);
const beforeRefundB = await readHd(DEAL.B);
const stepB = sellerStep(beforeRefundB, B.terms, B.check.keyLock, beforeRefundB.ledger, SAFETY);
must(stepB.step === 'stop', 'seller guard must refuse to reveal B after its deadline');
const refundB = await net.invoke(keys.thirdParty, net.call(contractId, 'refund', toArgs.u64(DEAL.B)), 'anyone refunds deal B to the agency');
must(refundB.tx.status === 'SUCCESS', `refund B: ${JSON.stringify(refundB.tx)}`);
await expectRefusal(pub.agency, 'refund', [toArgs.u64(DEAL.B)], 'refund B twice', E.NotFunded);
const dealB = await readHd(DEAL.B);
must(dealB.state === 'Refunded' && dealB.keySecret === undefined, 'deal B not refunded or key present');
log('deal B: refunded to the agency, key never published');
balanceLog.end = await balances();

// ------------------------------------------------------------------ 9. disclosure scan, accounting
const allTx = net.included.filter((t) => t.status === 'SUCCESS' || t.status === 'FAILED');
const blobs = await Promise.all(allTx.map(async (t) => ({ hash: t.hash, ...(await rawTransaction(t.hash)) })));
const events = await contractEvents(contractId, startLedger);
const inBlobs = (needle: Buffer) => blobs.filter((b) => b.blobs.some((x) => Buffer.from(x, 'base64').includes(needle))).map((b) => b.hash);
const inEvents = (needle: Buffer) => events.filter((e) => Buffer.from(e.value, 'base64').includes(needle)).map((e) => e.txHash);
const disclosure = {
  dealB: { requestsContainingKey: net.sentBytes(secretB).length, includedTxContainingKey: inBlobs(secretB), eventsContainingKey: inEvents(secretB), scannedRequests: net.outgoing.length, scannedIncludedTx: blobs.length, scannedEvents: events.length },
  dealA: { requestsContainingKeyBeforeRevealDecision: secretARequests.filter(({ i }) => i < requestsBeforeReveal).length, firstRequestContainingKey: secretARequests[0]?.o.label, includedTxContainingKey: inBlobs(secretA) },
};
must(disclosure.dealB.requestsContainingKey === 0 && disclosure.dealB.includedTxContainingKey.length === 0 && disclosure.dealB.eventsContainingKey.length === 0, 'B key disclosed');
const fees = (who: string) => allTx.filter((t) => t.source === who).reduce((a, t) => a + BigInt(t.feeChargedStroops ?? 0), 0n);
const delta = (k: 'amara' | 'agency' | 'thirdParty') => BigInt(balanceLog.end![k]) - BigInt(balanceLog.start![k]);
const accounting = {
  amara: { delta: delta('amara').toString(), expected: (AMOUNT.A + AMOUNT.C - fees(pub.amara)).toString() },
  agency: { delta: delta('agency').toString(), expected: (-AMOUNT.A - AMOUNT.C - fees(pub.agency)).toString() },
  thirdParty: { delta: delta('thirdParty').toString(), expected: (-fees(pub.thirdParty)).toString() },
  escrowEnd: balanceLog.end!.escrow,
};
for (const k of ['amara', 'agency', 'thirdParty'] as const) must(accounting[k].delta === accounting[k].expected, `accounting ${k}: ${JSON.stringify(accounting[k])}`);
must(accounting.escrowEnd === '0', 'escrow not empty');
log(`accounting exact: Amara +${Number(delta('amara')) / 1e7} XLM, agency ${Number(delta('agency')) / 1e7} XLM, escrow 0`);

// ------------------------------------------------------------------ 10. public report (no secret)
const saleSummary = (s: Sale) => ({
  dealId: Number(s.terms.dealId),
  amountStroops: s.terms.amount.toString(),
  claimDeadlineLedger: s.terms.claimDeadlineLedger,
  keyLock: s.check.keyLock.toString(),
  manifestRoot: s.check.manifestRoot.toString('hex'),
  saleBinding: s.check.saleBinding.toString(),
  offerBinding: offerBinding(s.terms).toString(),
  agencyBabyJubjubPk: s.agencyKey.pk.map(String),
  previewSha256: sha256(s.preview),
  prove: s.prove,
  agencyVerifySeconds: s.verifySeconds,
  fund: s.fund,
  fundSimulation: { instructions: s.fundSim!.instructions, minResourceFee: s.fundSim!.minResourceFee },
});
mkdirSync(OUT, { recursive: true });
const offerFile = 'deployments/hd-offer-deal-1.json.gz';
const report = {
  note: 'Stellar TESTNET only, ephemeral Friendbot accounts, public-domain photo (NASA AS11-40-5903). No private key is stored here.',
  date: new Date().toISOString(),
  network: { rpc: RPC_URL, passphrase: network.passphrase, networkId: NETWORK_ID.toString('hex'), protocolVersion: network.protocolVersion, rpcVersion: version.version },
  contract: { id: contractId, explorer: explorerContract(contractId), wasmSha256: wasmHash, wasmBytes: wasm.length, upload: upload.tx, create: create.tx, revealWindowLedgers: 720, hdVkSha256: onChainVk },
  photo: { pngSha256: sha256(png), rgbSha256: sha256(photo.rgb), width: 1920, height: 1080, geometry: HD_1080P },
  prover: { ...pool, wasm: undefined, zkey: undefined },
  token: { nativeSac: NATIVE_SAC },
  accounts: pub,
  deals: {
    A: {
      ...saleSummary(A),
      role: 'HD sale: 225 proofs verified by the agency, funded, locked, revealed without simulation, decrypted',
      offerFile,
      previewFile: 'deployments/hd-preview-deal-1.png',
      offerRefusals,
      wrongPriceFunding: { simulated: wrongPrice.rec.ok, agencyDecision: wrongPriceDecision },
      lock: lockA.tx,
      revealDeadlineLedger: preReveal.revealDeadline,
      preReveal,
      claim: claimTx,
      keySecretPublishedOnChain: dealA.keySecret.toString(),
      decryption,
    },
    B: { ...saleSummary(B), role: 'distinct HD sale of the same photo, fresh secrets: verified and funded, never locked nor revealed, refunded', refund: refundB.tx, finalState: dealB.state },
    C: { dealId: 3, role: 'canary: secret public by design, checks the hand-built claim footprint and resources', fund: cFund.tx, claimSimulation: { ...c, footprint: undefined, footprintMatchesBuilder: fpMatch }, claim: canaryClaim },
  },
  refusals,
  disclosure,
  balances: balanceLog,
  accounting,
  includedTransactions: net.included.map(({ label, hash, status, ledger, feeChargedStroops, explorer }) => ({ label, hash, status, ledger, feeChargedStroops, explorer })),
  rpcRequests: { simulations: net.outgoing.filter((o) => o.kind === 'simulate').length, submissions: net.outgoing.filter((o) => o.kind === 'send').length },
};
const text = JSON.stringify(report, null, 1) + '\n';
const offerText = JSON.stringify(A.offer);
const forbidden = [...Object.values(keys).map((k) => k.secret()), A.agencyKey.sk.toString(), B.agencyKey.sk.toString(), B.keySecret.toString(), B.keySecret.toString(16)];
must(!forbidden.some((f) => text.includes(f) || offerText.includes(f)) && !/\bS[A-Z2-7]{55}\b/.test(text), 'report or offer would contain a secret');
writeFileSync(join(OUT, 'hd-testnet.json'), text);
writeFileSync(join(PROTO_ROOT, offerFile), gzipSync(offerText, { level: 9 }));
writeFileSync(join(OUT, 'hd-preview-deal-1.png'), encodePng(240, 135, A.preview));
log('wrote deployments/hd-testnet.json, the public offer of deal A (gzip) and its 240×135 preview');
await (globalThis as { curve_bn128?: { terminate(): Promise<void> } }).curve_bn128?.terminate();
process.exit(0);
