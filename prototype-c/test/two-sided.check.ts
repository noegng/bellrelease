import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { offerBinding } from '../src/binding.ts';
import { verifyHdOffer, type HdExpect } from '../src/hd/buyer.ts';
import type { HdOffer } from '../src/hd/offer.ts';
import { findTermsProblem, parsePackage, previewRgb, provenPreviewPng, serializePackage, type SalePackage } from '../src/hd/package.ts';
import { networkId } from '../src/hd/sale.ts';
import { FIXTURES_DIR, PROTO_ROOT } from '../src/paths.ts';
import { PASSPHRASE } from '../src/testnet.ts';
import { createZkcp } from '../src/zkcp.ts';

// The offer recorded on testnet by `pnpm sale`: 4 real proofs, so the buyer's checks run without Circom or a
// proving key, in CI as well.
const text = gunzipSync(readFileSync(join(PROTO_ROOT, 'deployments/two-sided-offer.json.gz'))).toString('utf8');
const vkey: unknown = JSON.parse(readFileSync(join(FIXTURES_DIR, 'hd-vkey.json'), 'utf8'));
const z = await createZkcp();
const sale = parsePackage(text);
const { terms } = sale;
const rules = { contract: terms.contract, token: terms.token, buyer: terms.buyer, maxAmount: terms.amount };
const now = terms.claimDeadlineLedger - 600;
after(async () => {
  await (globalThis as { curve_bn128?: { terminate(): Promise<void> } }).curve_bn128?.terminate();
});

const expected = (s: SalePackage): HdExpect => ({
  buyerPk: [BigInt(sale.offer.buyerPk[0]!), BigInt(sale.offer.buyerPk[1]!)],
  networkId: networkId(PASSPHRASE),
  offerBinding: offerBinding(s.terms),
  geometry: s.offer.geometry,
  preview: previewRgb(s),
});
const verdict = async (offer: HdOffer, e = expected(sale)) => {
  const r = await verifyHdOffer(z, vkey, offer, e);
  return r.ok ? 'ok' : r.reason;
};

test('the recorded sale file passes the buyer’s terms and proofs, and survives a round trip', async () => {
  assert.equal(findTermsProblem(terms, rules, now), undefined);
  assert.equal(await verdict(sale.offer), 'ok');
  assert.deepEqual(parsePackage(serializePackage(sale)), sale);
});

test('refused before payment: another price, preview, photo element or proof than the proven ones', async () => {
  const dearer = { ...sale, terms: { ...terms, amount: terms.amount + 1n } };
  assert.equal(await verdict(sale.offer, expected(dearer)), 'tile 0: sale binding differs');

  const preview = new Uint8Array(previewRgb(sale));
  preview[0] = preview[0]! ^ 1;
  assert.equal(await verdict(sale.offer, { ...expected(sale), preview }), 'tile 0: preview differs from the one shown');

  const [first, ...rest] = sale.offer.tiles;
  const withFirst = (tile: Partial<HdOffer['tiles'][number]>): HdOffer => ({ ...sale.offer, tiles: [{ ...first!, ...tile }, ...rest] });
  assert.equal(await verdict(withFirst({ ciphertext: [...first!.ciphertext, '0'] })), 'tile 0: wrong ciphertext length');
  assert.equal(await verdict(withFirst({ proof: rest[0]!.proof })), 'tile 0: invalid Groth16 proof');
});

test('refused before payment: a swapped tile, an altered ciphertext or an unsafe sender key', async () => {
  const [first, second, ...rest] = sale.offer.tiles;
  assert.equal(await verdict({ ...sale.offer, tiles: [second!, first!, ...rest] }), 'tile 0: out of place');
  const ciphertext = [(BigInt(first!.ciphertext[0]!) ^ 1n).toString(), ...first!.ciphertext.slice(1)];
  assert.equal(await verdict({ ...sale.offer, tiles: [{ ...first!, ciphertext }, second!, ...rest] }), 'tile 0: ciphertext does not match its commitment');
  // (0, -1) is the Baby Jubjub point of order 2: a shared secret built on it would be predictable.
  const minusOne = '21888242871839275222246405745257275088548364400416034343698204186575808495616';
  assert.match(await verdict({ ...sale.offer, ephPk: ['0', minusOne] }), /^invalid ephemeral public key/);
});

test('the saved preview holds only the proven pixels, whatever else the seller put in the file', () => {
  const png = sale.previewPng;
  const chunk = Buffer.concat([Buffer.from([0, 0, 0, 8]), Buffer.from('acTL'), Buffer.from([0, 0, 0, 1, 0, 0, 0, 0]), Buffer.alloc(4)]);
  // Right after IHDR (8-byte signature + 25-byte chunk), where an animated PNG announces its frames.
  const animated = { ...sale, previewPng: Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)]) };
  assert.deepEqual(previewRgb(animated), previewRgb(sale));
  const saved = Buffer.from(provenPreviewPng(animated));
  assert.equal(saved.includes('acTL'), false);
  assert.deepEqual(saved, Buffer.from(provenPreviewPng(sale)));
});

test('refused before payment: terms the buyer did not agree to', () => {
  const problem = (change: Partial<typeof terms>, ledger = now) => findTermsProblem({ ...terms, ...change }, rules, ledger);
  assert.equal(problem({ contract: terms.token }), 'another escrow contract');
  assert.equal(problem({ token: terms.contract }), 'another token than native XLM');
  assert.equal(problem({ buyer: terms.seller }), 'made for another buyer');
  assert.equal(problem({ seller: terms.buyer }), 'seller and buyer are the same account');
  assert.equal(problem({ amount: terms.amount + 1n }), 'price above your limit');
  assert.equal(problem({ amount: 0n }), 'price above your limit');
  assert.equal(problem({}, terms.claimDeadlineLedger - 149), 'too close to the deadline: ask for a new offer');
  assert.equal(problem({}, terms.claimDeadlineLedger - 721), 'deadline more than 720 ledgers away');
});

test('a malformed sale file is refused before any check', () => {
  const broken = (edit: (p: any) => void) => {
    const p = JSON.parse(text);
    edit(p);
    return () => parsePackage(JSON.stringify(p));
  };
  assert.throws(() => parsePackage('[]'), /not a BellRelease sale file/);
  assert.throws(broken((p) => (p.terms.seller = 'someone')), /invalid seller address/);
  assert.throws(broken((p) => (p.terms.amount = '-5')), /invalid amount/);
  assert.throws(broken((p) => (p.terms.claimDeadlineLedger = 1.5)), /invalid claimDeadlineLedger/);
  assert.throws(broken((p) => (p.offer.tiles[0].ciphertext = [1])), /invalid offer tiles/);
  assert.throws(broken((p) => (p.offer.geometry.width = 1e9)), /tiles must divide|larger than/);
  // The seller cannot choose a coarser preview: the scale is the circuit's.
  assert.equal(broken((p) => (p.offer.geometry.logBlock = 5))().offer.geometry.logBlock, 3);
});
