// Full prototype C run on Stellar TESTNET with ephemeral Friendbot accounts and public demo data.
//
//   deploy → deal B (refund, never revealed) → deal C (public canary: Poseidon, footprint, resources)
//   → deal A: prove 128×72, fund, lock (no secret), refusals, wait past the claim deadline,
//     reveal with a hand-built footprint (no simulation), agency decrypts the exact original.
//
// Secret keys (Stellar seeds, Baby Jubjub keys, key secrets of deals A and B) live only in this process.
// Public results go to deployments/ ; nothing secret is written anywhere (checked before writing).
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Address, Keypair, Operation, rpc, xdr } from '@stellar/stellar-sdk';
import { offerBinding, type DealTerms } from '../src/binding.ts';
import { verifyOffer } from '../src/buyer.ts';
import { CLAIM_RESOURCES, buildClaimTx, bytes32, claimFootprint, instanceKey } from '../src/chain.ts';
import { decodePngRgb } from '../src/png.ts';
import { createOffer, retryDecision, sellerStep, type PublicOffer } from '../src/seller.ts';
import { createZkcp, type KeyPair } from '../src/zkcp.ts';
import { EXISTING_PUBLIC_JSON, FIXTURES_DIR, ORIGINAL_PNG, PROTO_ROOT } from '../src/paths.ts';
import {
  NATIVE_SAC,
  PASSPHRASE,
  RPC_URL,
  RecordingRpc,
  contractCode,
  contractEvents,
  explorerContract,
  plain,
  rawRpc,
  rawTransaction,
  readDeal,
  sacBalance,
  toArgs,
  xlmBalance,
  type SimRecord,
  type TxRecord,
} from '../src/testnet.ts';
import { encodePng } from '../../scripts/lib/png.ts';

const WASM = join(PROTO_ROOT, 'contract/target/wasm32v1-none/release/bellrelease_zkcp.wasm');
const OUT = join(PROTO_ROOT, 'deployments');
const CLAIM_WINDOW = 140; // ledgers from proof time; the contract requires ≥ 120 from funding
const SAFETY = 60; // ledgers of margin the seller requires before the reveal deadline
const AMOUNT = { A: 250_000_000n, B: 100_000_000n, C: 10_000_000n }; // 25, 10 and 1 XLM
const DEAL = { A: 1n, B: 2n, C: 3n };

const log = (s: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${s}`);
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
function must(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const net = new RecordingRpc();
const S = net.server;
const z = await createZkcp();
const vkey = JSON.parse(readFileSync(join(FIXTURES_DIR, 'vkey.json'), 'utf8'));
const [origCommitment, previewCommitment] = (JSON.parse(readFileSync(EXISTING_PUBLIC_JSON, 'utf8')) as string[]).map(BigInt) as [bigint, bigint];
const original = decodePngRgb(readFileSync(ORIGINAL_PNG));

// ------------------------------------------------------------------ 0. network, accounts
const network = await rawRpc('getNetwork');
const version = await rawRpc('getVersionInfo');
must(network.passphrase === PASSPHRASE, `not testnet: ${network.passphrase}`);
must(network.protocolVersion === 30, `expected protocol 30, got ${network.protocolVersion}`);
log(`testnet, protocol ${network.protocolVersion}, RPC ${version.version}`);

const keys = { deployer: Keypair.random(), amara: Keypair.random(), agency: Keypair.random(), thirdParty: Keypair.random() };
const pub = Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, v.publicKey()])) as Record<keyof typeof keys, string>;
for (const [name, kp] of Object.entries(keys)) {
  const r = await fetch(`${network.friendbotUrl ?? 'https://friendbot.stellar.org/'}?addr=${kp.publicKey()}`);
  must(r.ok, `friendbot ${name}: ${r.status}`);
}
log(`Friendbot funded 4 ephemeral accounts`);
const balances = async () => ({
  amara: (await xlmBalance(S, pub.amara)).toString(),
  agency: (await xlmBalance(S, pub.agency)).toString(),
  thirdParty: (await xlmBalance(S, pub.thirdParty)).toString(),
  escrow: contractId ? (await sacBalance(S, NATIVE_SAC, contractId)).toString() : '0',
  ledger: await net.latestLedger(),
});
let contractId = '';
const balanceLog: Record<string, Awaited<ReturnType<typeof balances>>> = { start: await balances() };

// ------------------------------------------------------------------ 1. deploy
const wasm = readFileSync(WASM);
const wasmHash = sha256(wasm);
const sacInstance = await S.getLedgerEntries(instanceKey(NATIVE_SAC));
must(sacInstance.entries.length === 1, 'native SAC not deployed on testnet');
const upload = await net.invoke(keys.deployer, Operation.uploadContractWasm({ wasm }), 'upload wasm');
must(upload.tx.status === 'SUCCESS', `upload: ${upload.tx.status}`);
const create = await net.invoke(
  keys.deployer,
  Operation.createCustomContract({ address: Address.fromString(pub.deployer), wasmHash: Buffer.from(wasmHash, 'hex'), salt: randomBytes(32) }),
  'create contract',
);
must(create.tx.status === 'SUCCESS', `create: ${create.tx.status}`);
contractId = create.tx.returnValue as string;
const deployed = await contractCode(S, contractId);
must(deployed.wasmHash === wasmHash && deployed.codeLive, 'deployed wasm hash differs from the local build');
log(`contract ${contractId} (wasm ${wasmHash.slice(0, 12)}…)`);
const startLedger = upload.tx.ledger!;

// ------------------------------------------------------------------ helpers per deal
interface Deal {
  name: 'A' | 'B' | 'C';
  terms: DealTerms;
  agencyKey: KeyPair;
  offer: PublicOffer;
  keySecret: bigint;
  keyLock: bigint;
  ephPk: readonly [bigint, bigint];
  proveMs: number;
  fund?: TxRecord;
  fundSim?: SimRecord;
}

const offerArg = (s: string[]) =>
  xdr.ScVal.scvMap(
    (
      [
        ['buyer_pk_x', s[4]],
        ['buyer_pk_y', s[5]],
        ['ct_commitment', s[2]],
        ['eph_pk_x', s[6]],
        ['eph_pk_y', s[7]],
        ['key_lock', s[3]],
        ['orig_commitment', s[0]],
        ['preview_commitment', s[1]],
      ] as const
    ).map(([k, v]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val: toArgs.fr(v!) })),
  );
const proofArg = (p: PublicOffer['sorobanProof']) =>
  xdr.ScVal.scvMap((['a', 'b', 'c'] as const).map((k) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val: toArgs.hex(p[k]) })));
const fundArgs = (d: Deal, dealId = d.terms.dealId) => [
  toArgs.address(d.terms.buyer),
  toArgs.u64(dealId),
  toArgs.address(d.terms.seller),
  toArgs.address(d.terms.token),
  toArgs.i128(d.terms.amount),
  toArgs.u32(d.terms.claimDeadlineLedger),
  offerArg(d.offer.publicSignals),
  proofArg(d.offer.sorobanProof),
];

async function proveAndFund(name: Deal['name']): Promise<Deal> {
  const agencyKey = z.newKeyPair(); // agency's Baby Jubjub key, one per deal, in memory only
  const terms: DealTerms = {
    contract: contractId,
    dealId: DEAL[name],
    seller: pub.amara,
    buyer: pub.agency,
    thirdParty: pub.thirdParty,
    token: NATIVE_SAC,
    amount: AMOUNT[name],
    claimDeadlineLedger: (await net.latestLedger()) + CLAIM_WINDOW,
  };
  log(`deal ${name}: proving 128×72 for deadline ledger ${terms.claimDeadlineLedger}…`);
  const { offer, keySecret, proveMs } = await createOffer(z, ORIGINAL_PNG, agencyKey.pk, terms);
  const check = await verifyOffer(z, vkey, offer, { buyerPk: agencyKey.pk, previewCommitment, origCommitment, terms });
  must(check.ok, `deal ${name}: agency rejects offer: ${!check.ok && check.reason}`);
  const deal: Deal = { name, terms, agencyKey, offer, keySecret, keyLock: check.keyLock, ephPk: check.ephPk, proveMs: Math.round(proveMs) };
  const r = await net.invoke(keys.agency, net.call(contractId, 'fund', ...fundArgs(deal)), `fund deal ${name}`);
  must(r.tx.status === 'SUCCESS', `fund ${name}: ${JSON.stringify(r.tx)}`);
  deal.fund = r.tx;
  deal.fundSim = r.sim;
  const onChain = await readDeal(S, contractId, terms.dealId);
  must(onChain.state === 'Funded', `deal ${name} not Funded after fund`);
  log(`deal ${name}: funded (${Number(terms.amount) / 1e7} XLM), proof ${deal.proveMs} ms, fund ${r.sim.instructions} instructions`);
  return deal;
}

const refusals: (SimRecord & { kind: 'simulation'; expected: string })[] = [];
const expectRefusal = async (source: string, fn: string, args: xdr.ScVal[], label: string, expected: number | 'auth', authMode?: 'enforce') => {
  const r = await net.refusal(source, contractId, fn, args, label, authMode);
  const ok = !r.ok && (expected === 'auth' ? r.contractError === undefined && /auth/i.test(r.error ?? '') : r.contractError === expected);
  must(ok, `${label}: expected ${expected}, observed ${JSON.stringify(r)}`);
  refusals.push({ ...r, kind: 'simulation', expected: String(expected) });
  log(`  refused (simulation) ${label} → ${r.contractError ?? r.error}`);
};
const E = { DealExists: 3, KeyLockUsed: 4, NotFunded: 10, ClaimWindowClosed: 11, WrongKey: 12, ClaimWindowOpen: 13 } as const;

// ------------------------------------------------------------------ 2. deal B: will be refunded, secret never revealed
const B = await proveAndFund('B');

// ------------------------------------------------------------------ 3. deal C: public canary for Poseidon, footprint and resources
const C = await proveAndFund('C');
const canaryTx = await net.build(pub.amara, net.call(contractId, 'claim', toArgs.u64(C.terms.dealId), toArgs.fr(C.keySecret)));
const canarySim = await net.simulate(canaryTx, 'canary claim C (secret public by design)');
must(canarySim.rec.ok, `canary claim simulation failed: ${canarySim.rec.error}`);
const builtFp = claimFootprint({ contract: contractId, dealId: C.terms.dealId, token: NATIVE_SAC, seller: pub.amara, wasmHash: Buffer.from(wasmHash, 'hex') });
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
const canaryDeal = await readDeal(S, contractId, C.terms.dealId);
must(canaryDeal.state === 'Claimed' && 'keySecret' in canaryDeal && canaryDeal.keySecret === C.keySecret, 'canary not claimed with its key');
must(z.keyLock(C.keySecret) === C.keyLock, 'circomlib Poseidon(keySecret) != keyLock');
log(`canary C: host Poseidon accepted the circomlib preimage on testnet; footprint identical; ${c.instructions} instructions`);

// ------------------------------------------------------------------ 4. deal A: the sale
const A = await proveAndFund('A');
const secretA = bytes32(A.keySecret);
const secretB = bytes32(B.keySecret);

// Anyone may try a claim; a wrong key on B is included on chain and moves nothing.
const thirdAcct = await S.getAccount(pub.thirdParty);
const wrongKeyB = buildClaimTx({
  source: thirdAcct,
  passphrase: PASSPHRASE,
  contract: contractId,
  dealId: B.terms.dealId,
  keySecret: 42n,
  token: NATIVE_SAC,
  seller: pub.amara,
  wasmHash: Buffer.from(wasmHash, 'hex'),
  maxLedger: B.terms.claimDeadlineLedger,
  inclusionFee: 10_000,
  resources: CLAIM_RESOURCES,
});
wrongKeyB.sign(keys.thirdParty);
const escrowBeforeWrong = await sacBalance(S, NATIVE_SAC, contractId);
const wrongKeyBTx = await net.send(wrongKeyB, 'third party claims B with a wrong key (included, must fail)', pub.thirdParty);
must(wrongKeyBTx.status === 'FAILED', `wrong-key claim on B should fail on chain: ${JSON.stringify(wrongKeyBTx)}`);
must((await sacBalance(S, NATIVE_SAC, contractId)) === escrowBeforeWrong, 'escrow balance moved after a failed claim');
log(`deal B: wrong-key claim included and failed, escrow unchanged`);

// Seller step 1: lock (no secret). Decided on state read from a closed ledger.
let observed = await readDeal(S, contractId, A.terms.dealId);
must(observed.state !== 'Missing', 'deal A missing');
const step1 = sellerStep(observed, A.terms, A.keyLock, observed.ledger, SAFETY);
must(step1.step === 'lock', `seller step before lock: ${JSON.stringify(step1)}`);
const lockA = await net.invoke(keys.amara, net.call(contractId, 'lock_claim', toArgs.u64(A.terms.dealId)), 'seller locks deal A (no secret)');
must(lockA.tx.status === 'SUCCESS', `lock A: ${JSON.stringify(lockA.tx)}`);
observed = await readDeal(S, contractId, A.terms.dealId);
must(observed.state === 'ClaimLocked', 'deal A not ClaimLocked');
log(`deal A: locked at ledger ${lockA.tx.ledger}, reveal deadline ${observed.revealDeadlineLedger}`);

// Refusals that carry no secret (simulations).
await expectRefusal(pub.agency, 'fund', fundArgs(A), 'fund deal A again (same id)', E.DealExists);
await expectRefusal(pub.agency, 'fund', fundArgs(A, 99n), 'fund another id with the same key lock', E.KeyLockUsed);
await expectRefusal(pub.agency, 'refund', [toArgs.u64(A.terms.dealId)], 'agency refunds A before the deadline', E.ClaimWindowOpen);
await expectRefusal(pub.amara, 'lock_claim', [toArgs.u64(A.terms.dealId)], 'seller locks A a second time', E.NotFunded);
await expectRefusal(pub.agency, 'lock_claim', [toArgs.u64(B.terms.dealId)], 'agency locks B without the seller signature', 'auth', 'enforce');
await expectRefusal(pub.thirdParty, 'claim', [toArgs.u64(A.terms.dealId), toArgs.fr(42n)], 'claim A with a wrong key (host Poseidon runs)', E.WrongKey);

// ------------------------------------------------------------------ 5. deal B expires: refund without disclosure
await net.waitForLedger(B.terms.claimDeadlineLedger + 1, log);
await expectRefusal(pub.amara, 'lock_claim', [toArgs.u64(B.terms.dealId)], 'seller locks B after its claim deadline', E.ClaimWindowClosed);
const beforeRefundB = await readDeal(S, contractId, B.terms.dealId);
must(beforeRefundB.state !== 'Missing', 'deal B missing');
const stepB = sellerStep(beforeRefundB, B.terms, B.keyLock, beforeRefundB.ledger, SAFETY);
must(stepB.step === 'stop', 'seller guard must refuse to reveal B after its deadline');
const refundB = await net.invoke(keys.agency, net.call(contractId, 'refund', toArgs.u64(B.terms.dealId)), 'agency refunds deal B');
must(refundB.tx.status === 'SUCCESS', `refund B: ${JSON.stringify(refundB.tx)}`);
await expectRefusal(pub.agency, 'refund', [toArgs.u64(B.terms.dealId)], 'refund B twice', E.NotFunded);
const dealB = await readDeal(S, contractId, B.terms.dealId);
must(dealB.state === 'Refunded' && !('keySecret' in dealB && dealB.keySecret !== undefined), 'deal B not refunded or key present');
log(`deal B: refunded, key never published`);

// ------------------------------------------------------------------ 6. deal A past its claim deadline: refund frozen by the lock
await net.waitForLedger(A.terms.claimDeadlineLedger + 1, log);
await expectRefusal(pub.agency, 'refund', [toArgs.u64(A.terms.dealId)], 'agency refunds A after the claim deadline while locked', E.ClaimWindowOpen);

// ------------------------------------------------------------------ 7. pre-disclosure checks, then reveal without simulation
observed = await readDeal(S, contractId, A.terms.dealId);
must(observed.state === 'ClaimLocked', 'A no longer locked');
const amaraAcct = await S.getAccount(pub.amara);
const preReveal = {
  ledger: observed.ledger,
  sellerStep: sellerStep(observed, A.terms, A.keyLock, observed.ledger, SAFETY),
  lockFinal: lockA.tx.status === 'SUCCESS',
  revealDeadline: observed.revealDeadlineLedger!,
  ledgersOfMargin: observed.revealDeadlineLedger! - observed.ledger,
  deployedWasmIsLocalBuild: (await contractCode(S, contractId)).wasmHash === wasmHash,
  escrowHoldsPrice: (await sacBalance(S, NATIVE_SAC, contractId)) >= A.terms.amount,
  sellerAccountLive: (await xlmBalance(S, pub.amara)) > BigInt(CLAIM_RESOURCES.resourceFee + 10_000),
  footprintMatchesCanarySimulation: fpMatch,
  resourcesCover2xCanary: resourcesCover,
  wrongKeySimulationHitsPoseidon: refusals.some((r) => r.contractError === E.WrongKey),
  secretAInAnyRequestSoFar: net.sentBytes(secretA).length,
};
must(preReveal.sellerStep.step === 'reveal', `seller guard: ${JSON.stringify(preReveal.sellerStep)}`);
must(
  preReveal.deployedWasmIsLocalBuild && preReveal.escrowHoldsPrice && preReveal.sellerAccountLive && preReveal.secretAInAnyRequestSoFar === 0,
  `pre-disclosure checks failed: ${JSON.stringify(preReveal)}`,
);
const requestsBeforeReveal = net.outgoing.length;
const claimA = buildClaimTx({
  source: amaraAcct,
  passphrase: PASSPHRASE,
  contract: contractId,
  dealId: A.terms.dealId,
  keySecret: A.keySecret,
  token: NATIVE_SAC,
  seller: pub.amara,
  wasmHash: Buffer.from(wasmHash, 'hex'),
  maxLedger: preReveal.revealDeadline,
  inclusionFee: 10_000,
  resources: CLAIM_RESOURCES,
});
claimA.sign(keys.amara);
log(`deal A: all pre-disclosure checks pass, ${preReveal.ledgersOfMargin} ledgers of margin → revealing`);
const claimAttempts: TxRecord[] = [await net.send(claimA, 'claim A (hand-built footprint, no simulation)', pub.amara)];
for (let attempt = 1; claimAttempts.at(-1)!.status !== 'SUCCESS' && attempt <= 3; attempt++) {
  const now = await readDeal(S, contractId, A.terms.dealId);
  const next = now.state === 'Missing' ? { next: 'lost' as const, reason: 'missing' } : retryDecision(now, now.ledger);
  log(`  claim attempt ${attempt} ${claimAttempts.at(-1)!.status} → ${JSON.stringify(next)}`);
  if (next.next !== 'retry') break;
  // The key may already be visible: simulating now costs no extra secrecy.
  const retry = await net.build(pub.amara, net.call(contractId, 'claim', toArgs.u64(A.terms.dealId), toArgs.fr(A.keySecret)), 100_000 * (attempt + 1));
  const sim = await net.simulate(retry, `claim A retry ${attempt}`);
  if (!sim.rec.ok) break;
  const prepared = rpc.assembleTransaction(retry, sim.sim).build();
  prepared.sign(keys.amara);
  claimAttempts.push(await net.send(prepared, `claim A retry ${attempt}`, pub.amara));
}
must(claimAttempts.at(-1)!.status === 'SUCCESS', `claim A failed: ${JSON.stringify(claimAttempts)}`);
const secretARequests = net.outgoing.map((o, i) => ({ i, o })).filter(({ o }) => Buffer.from(o.xdr, 'base64').includes(secretA));
must(secretARequests.every(({ i }) => i >= requestsBeforeReveal), 'secret A left the process before the reveal decision');
log(`deal A: claimed in ledger ${claimAttempts.at(-1)!.ledger}`);

// ------------------------------------------------------------------ 8. agency: key from the chain, decrypt, compare
const dealA = await readDeal(S, contractId, A.terms.dealId);
must(dealA.state === 'Claimed' && 'keySecret' in dealA && dealA.keySecret !== undefined, 'deal A not claimed');
const t0 = performance.now();
const recovered = z.open(A.offer.ciphertext.map(BigInt), A.ephPk, dealA.keySecret, A.agencyKey.sk, original.rgb.length);
const decryptMs = Math.round(performance.now() - t0);
const rebuilt = encodePng(original.width, original.height, recovered);
const decryption = {
  keySecretSource: 'getLedgerEntries(deal A).key_secret',
  decryptMs,
  bytes: recovered.length,
  rgbSha256: sha256(recovered),
  originalRgbSha256: sha256(original.rgb),
  identicalRgb: Buffer.from(recovered).equals(Buffer.from(original.rgb)),
  rebuiltPngSha256: sha256(rebuilt),
  originalPngSha256: sha256(readFileSync(ORIGINAL_PNG)),
  identicalPngFile: Buffer.from(rebuilt).equals(readFileSync(ORIGINAL_PNG)),
  otherAgencyKeyFails: (() => {
    try {
      z.open(A.offer.ciphertext.map(BigInt), A.ephPk, dealA.keySecret, z.newKeyPair().sk, original.rgb.length);
      return false;
    } catch {
      return true;
    }
  })(),
};
must(decryption.identicalRgb && decryption.identicalPngFile && decryption.otherAgencyKeyFails, `decryption: ${JSON.stringify(decryption)}`);
log(`agency: 27 648 RGB bytes identical, PNG rebuilt byte for byte (${decryption.rebuiltPngSha256.slice(0, 12)}…)`);

await expectRefusal(pub.thirdParty, 'claim', [toArgs.u64(A.terms.dealId), toArgs.fr(A.keySecret)], 'replay claim A after payment (key already public)', E.NotFunded);
await expectRefusal(pub.agency, 'refund', [toArgs.u64(A.terms.dealId)], 'refund A after payment', E.NotFunded);
balanceLog.end = await balances();

// ------------------------------------------------------------------ 9. disclosure scan for B, accounting
const allTx = net.included.filter((t) => t.status === 'SUCCESS' || t.status === 'FAILED');
const blobs = await Promise.all(allTx.map(async (t) => ({ hash: t.hash, ...(await rawTransaction(t.hash)) })));
const events = await contractEvents(contractId, startLedger);
const inBlobs = (needle: Buffer) => blobs.filter((b) => b.blobs.some((x) => Buffer.from(x, 'base64').includes(needle))).map((b) => b.hash);
const inEvents = (needle: Buffer) => events.filter((e) => Buffer.from(e.value, 'base64').includes(needle)).map((e) => e.txHash);
const disclosure = {
  dealB: {
    requestsContainingKey: net.sentBytes(secretB).length,
    includedTxContainingKey: inBlobs(secretB),
    eventsContainingKey: inEvents(secretB),
    ledgerEntryKeySecret: 'keySecret' in dealB ? dealB.keySecret ?? null : null,
    scannedRequests: net.outgoing.length,
    scannedIncludedTx: blobs.length,
    scannedEvents: events.length,
  },
  dealA: {
    firstRequestContainingKey: secretARequests[0]?.o.label,
    requestsContainingKeyBeforeRevealDecision: secretARequests.filter(({ i }) => i < requestsBeforeReveal).length,
    includedTxContainingKey: inBlobs(secretA),
  },
};
must(disclosure.dealB.requestsContainingKey === 0 && disclosure.dealB.includedTxContainingKey.length === 0 && disclosure.dealB.eventsContainingKey.length === 0, 'B key disclosed');

const fees = (who: string) => allTx.filter((t) => t.source === who).reduce((a, t) => a + BigInt(t.feeChargedStroops ?? 0), 0n);
const delta = (k: 'amara' | 'agency' | 'thirdParty') => BigInt(balanceLog.end![k]) - BigInt(balanceLog.start![k]);
const accounting = {
  amara: { delta: delta('amara').toString(), expected: (AMOUNT.A + AMOUNT.C - fees(pub.amara)).toString(), fees: fees(pub.amara).toString() },
  agency: { delta: delta('agency').toString(), expected: (-AMOUNT.A - AMOUNT.C - fees(pub.agency)).toString(), fees: fees(pub.agency).toString() },
  thirdParty: { delta: delta('thirdParty').toString(), expected: (-fees(pub.thirdParty)).toString(), fees: fees(pub.thirdParty).toString() },
  escrowEnd: balanceLog.end!.escrow,
  deployerFees: fees(pub.deployer).toString(),
};
for (const k of ['amara', 'agency', 'thirdParty'] as const) must(accounting[k].delta === accounting[k].expected, `accounting ${k}: ${JSON.stringify(accounting[k])}`);
must(accounting.escrowEnd === '0', 'escrow not empty');
log(`accounting exact: Amara +${Number(delta('amara')) / 1e7} XLM, agency ${Number(delta('agency')) / 1e7} XLM, escrow 0`);

// ------------------------------------------------------------------ 10. public report (no secret)
const dealSummary = (d: Deal) => ({
  dealId: Number(d.terms.dealId),
  amountStroops: d.terms.amount.toString(),
  claimDeadlineLedger: d.terms.claimDeadlineLedger,
  keyLock: d.keyLock.toString(),
  offerBinding: offerBinding(d.terms).toString(),
  offerFile: `deployments/offer-deal-${d.terms.dealId}.json`,
  proveMs: d.proveMs,
  fund: d.fund,
  fundSimulation: { instructions: d.fundSim!.instructions, minResourceFee: d.fundSim!.minResourceFee },
});
mkdirSync(OUT, { recursive: true });
const report = {
  note: 'Stellar TESTNET only, ephemeral Friendbot accounts, public demo photo. No private key is stored here.',
  date: new Date().toISOString(),
  network: { rpc: RPC_URL, passphrase: network.passphrase, protocolVersion: network.protocolVersion, rpcVersion: version.version, captiveCore: version.captiveCoreVersion },
  contract: { id: contractId, explorer: explorerContract(contractId), wasmSha256: wasmHash, wasmBytes: wasm.length, upload: upload.tx, create: create.tx, revealWindowLedgers: 720 },
  token: { nativeSac: NATIVE_SAC },
  accounts: pub,
  deals: {
    A: {
      ...dealSummary(A),
      role: 'sale: lock, reveal after the claim deadline, agency decrypts',
      lock: lockA.tx,
      revealDeadlineLedger: preReveal.revealDeadline,
      preReveal,
      claimAttempts,
      keySecretPublishedOnChain: dealA.keySecret.toString(),
      decryption,
    },
    B: { ...dealSummary(B), role: 'expiry: never revealed, refunded', wrongKeyClaim: wrongKeyBTx, refund: refundB.tx, finalState: dealB.state },
    C: {
      ...dealSummary(C),
      role: 'canary: secret public by design, validates host Poseidon, footprint and resources before revealing A',
      claimSimulation: { ...c, footprint: undefined, footprintMatchesBuilder: fpMatch },
      claim: canaryClaim,
    },
  },
  refusals,
  disclosure,
  balances: balanceLog,
  accounting,
  includedTransactions: net.included.map(({ label, hash, status, ledger, feeChargedStroops, explorer }) => ({ label, hash, status, ledger, feeChargedStroops, explorer })),
  rpcRequests: { simulations: net.outgoing.filter((o) => o.kind === 'simulate').length, submissions: net.outgoing.filter((o) => o.kind === 'send').length },
};
const text = JSON.stringify(report, null, 1) + '\n';
const forbidden = [
  ...Object.values(keys).map((k) => k.secret()),
  A.agencyKey.sk.toString(),
  B.agencyKey.sk.toString(),
  C.agencyKey.sk.toString(),
  B.keySecret.toString(),
  B.keySecret.toString(16),
];
must(!forbidden.some((f) => text.includes(f)) && !/\bS[A-Z2-7]{55}\b/.test(text), 'report would contain a secret');
writeFileSync(join(OUT, 'testnet.json'), text);
for (const d of [A, B, C]) writeFileSync(join(OUT, `offer-deal-${d.terms.dealId}.json`), JSON.stringify(d.offer) + '\n');
log(`wrote deployments/testnet.json and 3 public offers`);
await (globalThis as { curve_bn128?: { terminate(): Promise<void> } }).curve_bn128?.terminate();
process.exit(0);
