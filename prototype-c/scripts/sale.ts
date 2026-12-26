// A sale between two people on Stellar TESTNET, through the deployed HD escrow. Each side runs its own commands
// in its own folder, and only two public files change hands: `buyer.json` and `offer.json`.
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Keypair, rpc, scValToNative } from '@stellar/stellar-sdk';
import { encodePng } from '../../scripts/lib/png.ts';
import { offerBinding, type SaleTerms } from '../src/binding.ts';
import { CLAIM_RESOURCES, buildClaimTx, bytes32 } from '../src/chain.ts';
import { openHdOffer, pinnedVkey, verifyHdOffer } from '../src/hd/buyer.ts';
import { claimFee } from '../src/hd/claim-fee.ts';
import { fundingDecision, fundingStatus, hdFundArgs, readHdDeal } from '../src/hd/escrow.ts';
import { createHdOffer } from '../src/hd/offer.ts';
import { findTermsProblem, parsePackage, previewRgb, provenPreviewPng, serializePackage, type SalePackage } from '../src/hd/package.ts';
import { parseFitTarget } from '../src/hd/photo.ts';
import { poolConcurrency, poolFromEnv, startPool } from '../src/hd/pool.ts';
import { networkId, saleBinding } from '../src/hd/sale.ts';
import { BUILD_DIR, FIXTURES_DIR, OUT_DIR, PROTO_ROOT } from '../src/paths.ts';
import { claimStep } from '../src/seller.ts';
import { NATIVE_SAC, PASSPHRASE, RecordingRpc, contractCode, explorerTx, toArgs, type TxRecord } from '../src/testnet.ts';
import { createZkcp, type KeyPair, type PubKey } from '../src/zkcp.ts';
import { checkUserTrialPrerequisites, prepareFittedPhotoWithFallback } from './hd-run.ts';

const USAGE = `A photo sale between two people on Stellar testnet. Test XLM only.

  Buyer    pnpm sale buyer-init                        creates keys, writes buyer.json: send it to the seller
  Seller   pnpm sale offer photo.jpg --for buyer.json --price 5
                                                       encrypts and proves, writes offer.json: send it to the buyer
  Buyer    pnpm sale fund offer.json --max-price 5     checks every proof, saves preview.png, pays nothing
  Buyer    pnpm sale fund offer.json --max-price 5 --pay
                                                       checks again, then locks the price
  Seller   pnpm sale claim                             pauses refunds, then collects and publishes the key
  Buyer    pnpm sale open                              reads the key from Stellar, writes photo.png
  Buyer    pnpm sale refund                            returns the price after the deadline

Options
  --dir <folder>   your side's private folder (default: out/sale/buyer or out/sale/seller)
  --fit <size>     photo size for \`offer\`: quick (256×144, default), 720p or 1080p (about 10 minutes of proving)

Keep each folder private: secret.json holds testnet keys and, for the seller, the photo key.`;

const recorded = JSON.parse(readFileSync(join(PROTO_ROOT, 'deployments/hd-testnet.json'), 'utf8')) as { contract: { id: string; wasmSha256: string; hdVkSha256: string } };
const CONTRACT = recorded.contract.id;
/** SHA-256 of the proving key published as release hd-proving-key-v1, which matches fixtures/hd-vkey.json. */
const PUBLISHED_ZKEY_SHA256 = 'bacb18c14d39faeb17fa4a133252d394a2b094a1e1f2e02ca7dc0fdbc371db95';
/** Below the 720-ledger reveal window, so the seller can lock at once; about an hour. */
const CLAIM_WINDOW = 700;
/** Ledgers the seller keeps in hand before publishing the key. */
const SAFETY = 60;
const NETWORK_ID = networkId(PASSPHRASE);

const { values: flags, positionals } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== '--'),
  allowPositionals: true,
  options: {
    dir: { type: 'string' },
    for: { type: 'string' },
    price: { type: 'string' },
    'max-price': { type: 'string' },
    fit: { type: 'string', default: 'quick' },
    pay: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});
const [command, file] = positionals;

const net = new RecordingRpc();
const z = await createZkcp();

function must(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
// pnpm runs scripts from the package folder; paths typed by a person are relative to where they stand.
const userPath = (p: string) => resolve(process.env.INIT_CWD ?? process.cwd(), p);
const roleDir = (role: 'buyer' | 'seller') => (flags.dir ? userPath(flags.dir) : join(OUT_DIR, 'sale', role));
const readText = (path: string) => readFileSync(path, 'utf8');

function stroops(price: string | undefined, flag: string): bigint {
  must(price && /^\d{1,6}(\.\d{1,7})?$/.test(price), `${flag} needs an amount in XLM, for example ${flag} 5`);
  const [whole, fraction = ''] = price.split('.');
  const value = BigInt(whole! + fraction.padEnd(7, '0'));
  must(value > 0n, `${flag} must be more than 0`);
  return value;
}
const xlm = (v: bigint) => `${Number(v) / 1e7} test XLM`;

async function fileSha256(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

function writeSecret(dir: string, secret: object): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, 'secret.json'), JSON.stringify(secret), { mode: 0o600, flag: 'wx' });
}

async function fundedAccount(): Promise<Keypair> {
  const account = Keypair.random();
  const { friendbotUrl } = await net.server.getNetwork();
  must(friendbotUrl, 'this RPC is not a testnet');
  const res = await fetch(`${friendbotUrl}?addr=${account.publicKey()}`);
  must(res.ok, `Friendbot answered HTTP ${res.status}: try again`);
  return account;
}

/** Appends a public receipt next to the secrets, so either side can show what it sent. */
function keepReceipt(dir: string, step: string, tx: TxRecord): void {
  must(tx.status === 'SUCCESS', `${step} did not succeed (${tx.status}, ${tx.hash}). Run the same command again: it resumes from the ledger.`);
  const path = join(dir, 'receipts.json');
  const receipts = existsSync(path) ? (JSON.parse(readText(path)) as object[]) : [];
  writeFileSync(path, JSON.stringify([...receipts, { step, hash: tx.hash, ledger: tx.ledger }], null, 2) + '\n');
  console.log(`${step}: ${explorerTx(tx.hash)}`);
}

interface BuyerSecret {
  stellarSecret: string;
  photoSecret: string;
}
function buyer(): { dir: string; account: Keypair; photoKey: KeyPair } {
  const dir = roleDir('buyer');
  const s = JSON.parse(readText(join(dir, 'secret.json'))) as BuyerSecret;
  const pub = JSON.parse(readText(join(dir, 'buyer.json'))) as { photoKey: [string, string] };
  return {
    dir,
    account: Keypair.fromSecret(s.stellarSecret),
    photoKey: { sk: BigInt(s.photoSecret), pk: [BigInt(pub.photoKey[0]), BigInt(pub.photoKey[1])] },
  };
}

async function buyerInit(): Promise<void> {
  const dir = roleDir('buyer');
  must(!existsSync(join(dir, 'secret.json')), `${dir} already holds a buyer. Use another --dir for a new sale.`);
  const account = await fundedAccount();
  const photoKey = z.newKeyPair();
  writeSecret(dir, { stellarSecret: account.secret(), photoSecret: photoKey.sk.toString() } satisfies BuyerSecret);
  writeFileSync(join(dir, 'buyer.json'), JSON.stringify({ stellar: account.publicKey(), photoKey: photoKey.pk.map(String) }, null, 2) + '\n');
  console.log(`Send this file to the seller: ${join(dir, 'buyer.json')}`);
}

function readBuyerCard(path: string): { stellar: string; photoKey: PubKey } {
  const card = JSON.parse(readText(path)) as { stellar?: unknown; photoKey?: unknown };
  must(typeof card.stellar === 'string' && /^G[A-Z2-7]{55}$/.test(card.stellar), 'buyer.json: invalid Stellar account');
  must(Array.isArray(card.photoKey) && card.photoKey.length === 2 && card.photoKey.every((v) => typeof v === 'string' && /^\d{1,77}$/.test(v)), 'buyer.json: invalid photo key');
  const photoKey: PubKey = [BigInt(card.photoKey[0] as string), BigInt(card.photoKey[1] as string)];
  const problem = z.validatePubKey(photoKey);
  must(!problem, `buyer.json: ${problem}`);
  return { stellar: card.stellar, photoKey };
}

interface SellerSecret {
  stellarSecret: string;
  keySecret: string;
}

async function offer(): Promise<void> {
  must(file && flags.for, 'Usage: pnpm sale offer photo.jpg --for buyer.json --price 5');
  const dir = roleDir('seller');
  must(!existsSync(join(dir, 'secret.json')), `${dir} already holds an offer. Use another --dir for a new sale.`);
  const amount = stroops(flags.price, '--price');
  const to = readBuyerCard(userPath(flags.for));
  const tile = join(BUILD_DIR, 'zkcp_tile_128x72');
  const pool = poolFromEnv(join(tile, 'zkcp_tile_128x72_js', 'zkcp_tile_128x72.wasm'), join(tile, 'zkcp_tile_128x72_final.zkey'));
  // The escrow and every buyer expect proofs from the published key; a locally generated one would make offers nobody can accept.
  must(existsSync(pool.zkey), `Before the first offer, download the published proving key (see "Try your own photo" in prototype-c/README.md) into ${pool.zkey}.`);
  must((await fileSha256(pool.zkey)) === PUBLISHED_ZKEY_SHA256, `${pool.zkey} is not the published proving key. Buyers would refuse every proof. Download it again (see "Try your own photo" in prototype-c/README.md).`);
  const missing = checkUserTrialPrerequisites({ wasm: pool.wasm, zkey: pool.zkey, mode: pool.mode });
  must(missing.length === 0, `Before the first offer:\n  - ${missing.join('\n  - ')}`);

  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const { validated: photo } = prepareFittedPhotoWithFallback(userPath(file), parseFitTarget(flags.fit), dir);
  const account = await fundedAccount();
  const terms: SaleTerms = {
    contract: CONTRACT,
    dealId: randomBytes(8).readBigUInt64BE(),
    seller: account.publicKey(),
    buyer: to.stellar,
    token: NATIVE_SAC,
    amount,
    claimDeadlineLedger: (await net.latestLedger()) + CLAIM_WINDOW,
  };
  console.log(`Proving ${photo.tileCount} encrypted tiles…`);
  const provers = await startPool(pool);
  const made = await createHdOffer(z, photo.rgb, photo.geometry, to.photoKey, NETWORK_ID, offerBinding(terms), { prove: provers.prove, concurrency: poolConcurrency(pool) });
  provers.close();
  writeSecret(dir, { stellarSecret: account.secret(), keySecret: made.keySecret.toString() } satisfies SellerSecret);
  const previewPng = Buffer.from(encodePng(photo.width >> photo.geometry.logBlock, photo.height >> photo.geometry.logBlock, made.preview));
  writeFileSync(join(dir, 'offer.json'), serializePackage({ terms, previewPng, offer: made.offer }));
  console.log(`Send this file to the buyer: ${join(dir, 'offer.json')}`);
}

/** Every check the buyer needs before paying, from its own keys and limits. */
async function checkOffer(sale: SalePackage, me: { account: Keypair; photoKey: KeyPair }, maxAmount: bigint) {
  const problem = findTermsProblem(sale.terms, { contract: CONTRACT, token: NATIVE_SAC, buyer: me.account.publicKey(), maxAmount }, await net.latestLedger());
  must(!problem, `Do not pay: ${problem}.`);
  const deployed = await contractCode(net.server, CONTRACT);
  must(deployed.codeLive && deployed.wasmHash === recorded.contract.wasmSha256, 'Do not pay: the escrow does not run the published code.');
  // The published code returns this digest from hd_vk_sha256, so a matching Wasm hash pins the key too.
  const vkey = pinnedVkey(readFileSync(join(FIXTURES_DIR, 'hd-vkey.json')), recorded.contract.hdVkSha256);
  const check = await verifyHdOffer(z, vkey, sale.offer, {
    buyerPk: me.photoKey.pk,
    networkId: NETWORK_ID,
    offerBinding: offerBinding(sale.terms),
    geometry: sale.offer.geometry,
    preview: previewRgb(sale),
  });
  must(check.ok, `Do not pay: ${check.ok ? '' : check.reason}.`);
  return check;
}

async function fund(): Promise<void> {
  must(file, 'Usage: pnpm sale fund offer.json --max-price 5 [--pay]');
  const me = buyer();
  const text = readText(userPath(file));
  const sale = parsePackage(text);
  const accepted = join(me.dir, 'accepted-offer.json');
  // That file is the only way to open or refund the sale already paid from this folder.
  must(!existsSync(accepted) || readText(accepted) === text, `${me.dir} already holds another sale. Use another --dir, with its own buyer-init, for a new one.`);
  // Check a saved attempt before applying the deadline for a NEW payment.
  const settled = async () => {
    const deal = await readHdDeal(net.server, CONTRACT, sale.terms.dealId);
    if (!deal) return false;
    const binding = saleBinding(NETWORK_ID, offerBinding(sale.terms), Buffer.from(sale.offer.manifestRoot, 'hex'));
    must(deal.buyer === me.account.publicKey(), 'This sale belongs to a different buyer.');
    console.log(fundingStatus(deal, bytes32(binding)));
    return true;
  };
  if (existsSync(accepted) && await settled()) return;
  const check = await checkOffer(sale, me, stroops(flags['max-price'], '--max-price'));
  must(check.manifestRoot.toString('hex') === sale.offer.manifestRoot, 'Offer manifest differs from the verified tiles.');
  writeFileSync(join(me.dir, 'preview.png'), provenPreviewPng(sale));
  console.log(`${check.tileCount} proofs verified: the encrypted photo matches ${join(me.dir, 'preview.png')}`);
  if (!flags.pay) {
    console.log(`Nothing paid. Look at the preview, then add --pay to lock ${xlm(sale.terms.amount)}.`);
    return;
  }
  const tx = await net.build(me.account.publicKey(), net.call(CONTRACT, 'fund_hd', ...hdFundArgs(sale.terms, check)));
  const { rec, sim } = await net.simulate(tx, 'fund_hd');
  if (!rec.ok && existsSync(accepted) && await settled()) return;
  must(rec.ok && rpc.Api.isSimulationSuccess(sim), `The escrow refuses this sale: ${rec.error}`);
  const decision = fundingDecision(check, sim.result && Buffer.from(scValToNative(sim.result.retval) as Buffer));
  must(decision.sign, `Do not pay: ${decision.sign ? '' : decision.reason}.`);
  // Kept before paying: without this copy the buyer could not open the photo.
  writeFileSync(accepted, text);
  const prepared = rpc.assembleTransaction(tx, sim).build();
  prepared.sign(me.account);
  const receipt = await net.send(prepared, 'fund_hd', me.account.publicKey());
  if (receipt.status !== 'SUCCESS' && await settled()) return;
  if (receipt.status === 'PENDING') throw new Error(`Payment unconfirmed (${receipt.hash}). Rerun this command to check the ledger before paying elsewhere.`);
  keepReceipt(me.dir, 'fund', receipt);
}

async function claim(retries = 1): Promise<void> {
  const dir = roleDir('seller');
  const secret = JSON.parse(readText(join(dir, 'secret.json'))) as SellerSecret;
  const account = Keypair.fromSecret(secret.stellarSecret);
  const keySecret = BigInt(secret.keySecret);
  const { terms } = parsePackage(readText(join(dir, 'offer.json')));
  const sentMarker = join(dir, 'claim-sent.json');
  const nextStep = async () => {
    const deal = await readHdDeal(net.server, CONTRACT, terms.dealId);
    must(deal, 'The buyer has not paid yet. Your key stays private.');
    return { deal, next: claimStep(deal, terms, z.keyLock(keySecret), deal.ledger, SAFETY, existsSync(sentMarker)) };
  };

  let { deal, next } = await nextStep();
  if (next.step === 'paid') {
    console.log(`Already paid ${xlm(terms.amount)}. The key is public.`);
    return;
  }
  must(next.step !== 'lost', `The key was sent, but the payment did not land in time: ${next.step === 'lost' ? next.reason : ''}.`);
  // Before the lock as well: a seller who cannot afford the claim should not pause the buyer's refund.
  const fee = await claimFee(net, CONTRACT, terms.seller, terms.buyer, existsSync(sentMarker));
  must(fee.ok, `${existsSync(sentMarker) ? 'Key may already be public. Retry claim immediately' : 'Nothing sent'}: ${fee.ok ? '' : fee.reason}.`);
  if (next.step === 'lock') {
    const { tx } = await net.invoke(account, net.call(CONTRACT, 'lock_claim', toArgs.u64(terms.dealId)), 'lock_claim');
    keepReceipt(dir, 'lock', tx);
    ({ deal, next } = await nextStep());
  }
  must(next.step === 'reveal', `Key kept private: ${next.step === 'stop' ? next.reason : 'refunds are not paused yet'}.`);
  const deployed = await contractCode(net.server, CONTRACT);
  must(deployed.codeLive && deployed.wasmHash === recorded.contract.wasmSha256, 'Key kept private: the escrow does not run the published code.');
  // Built without simulation: the RPC sees the key only in the transaction that pays for it.
  const tx = buildClaimTx({
    source: await net.server.getAccount(account.publicKey()),
    passphrase: PASSPHRASE,
    contract: CONTRACT,
    dealId: terms.dealId,
    keySecret,
    token: NATIVE_SAC,
    seller: account.publicKey(),
    wasmHash: Buffer.from(deployed.wasmHash, 'hex'),
    maxLedger: deal.revealDeadlineLedger!,
    inclusionFee: 10_000,
    resources: { ...CLAIM_RESOURCES, resourceFee: fee.resourceFee },
  });
  tx.sign(account);
  // Written before sending: if this attempt stalls, the next one knows the key may already be public and keeps trying.
  writeFileSync(sentMarker, JSON.stringify({ hash: Buffer.from(tx.hash()).toString('hex') }) + '\n');
  const receipt = await net.send(tx, 'claim', account.publicKey());
  if (receipt.status === 'FAILED' && retries > 0) {
    console.warn(`Claim failed (${receipt.hash}). Rechecking escrow and retrying once.`);
    return claim(retries - 1);
  }
  keepReceipt(dir, 'claim', receipt);
  console.log(`Paid ${xlm(terms.amount)}. The key is now public and opens the photo only for this buyer.`);
}

const acceptedOffer = (dir: string) => parsePackage(readText(join(dir, 'accepted-offer.json')));

async function open(): Promise<void> {
  const me = buyer();
  const { terms, offer: sealed } = acceptedOffer(me.dir);
  const deal = await readHdDeal(net.server, CONTRACT, terms.dealId);
  must(deal?.keySecret !== undefined, `No key yet: the sale is ${deal?.state ?? 'unfunded'}.`);
  const rgb = openHdOffer(z, sealed, deal.keySecret, me.photoKey.sk);
  writeFileSync(join(me.dir, 'photo.png'), encodePng(sealed.geometry.width, sealed.geometry.height, rgb));
  console.log(`Photo opened: ${join(me.dir, 'photo.png')}`);
}

async function refund(): Promise<void> {
  const me = buyer();
  const { terms } = acceptedOffer(me.dir);
  const { tx } = await net.invoke(me.account, net.call(CONTRACT, 'refund', toArgs.u64(terms.dealId)), 'refund');
  keepReceipt(me.dir, 'refund', tx);
}

const COMMANDS: Record<string, () => Promise<void>> = { 'buyer-init': buyerInit, offer, fund, claim, open, refund };
try {
  const run = command === undefined || flags.help ? undefined : COMMANDS[command];
  if (run) await run();
  else console.log(USAGE);
  process.exit(run || command === undefined || flags.help ? 0 : 1);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
