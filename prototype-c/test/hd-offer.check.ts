import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { groth16 } from 'snarkjs';
import { openHdOffer, tileCiphertextLength, verifyHdOffer, type HdExpect } from '../src/hd/buyer.ts';
import { FR } from '../src/field.ts';
import { createHdOffer, type HdOffer } from '../src/hd/offer.ts';
import { networkId } from '../src/hd/sale.ts';
import { HD_1080P, blockMean } from '../src/hd/tiles.ts';
import { createZkcp, type KeyPair, type Zkcp } from '../src/zkcp.ts';
import { SMALL, smallTileSetup } from './hd-setup.ts';

// Real Groth16 proofs over the same tile template, small instance: 16×8 image, 4 tiles of 8×4.
let z: Zkcp;
let vkey: unknown;
let prove: (input: Record<string, unknown>) => ReturnType<typeof groth16.fullProve>;
let agency: KeyPair;
let rgb: Uint8Array;
let sale: Awaited<ReturnType<typeof createHdOffer>>;
let other: Awaited<ReturnType<typeof createHdOffer>>;
const BINDING = 0xb1d1n;
const NETWORK = networkId('Test SDF Network ; September 2015');

before(async () => {
  z = await createZkcp();
  const setup = await smallTileSetup();
  vkey = setup.vkey;
  prove = (input) => groth16.fullProve(input, setup.wasm, setup.zkey);
  agency = z.newKeyPair();
  rgb = new Uint8Array(randomBytes(SMALL.width * SMALL.height * 3));
  sale = await createHdOffer(z, rgb, SMALL, agency.pk, NETWORK, BINDING, { prove, concurrency: 1 });
  // Same seller, same agency, other photo and other secret: a source of valid but foreign tiles.
  other = await createHdOffer(z, new Uint8Array(randomBytes(rgb.length)), SMALL, agency.pk, NETWORK, BINDING, { prove, concurrency: 1 });
});
after(async () => {
  await (globalThis as { curve_bn128?: { terminate(): Promise<void> } }).curve_bn128?.terminate();
});

const expect = (): HdExpect => ({ buyerPk: agency.pk, networkId: NETWORK, offerBinding: BINDING, geometry: SMALL, preview: sale.preview });
const reason = async (offer: HdOffer, e = expect()) => {
  const r = await verifyHdOffer(z, vkey, offer, e);
  return r.ok ? 'ok' : r.reason;
};
const withTiles = (tiles: HdOffer['tiles']): HdOffer => ({ ...sale.offer, tiles });

test('valid HD offer: 4 real proofs verified, same secret, same agency, same sale', async () => {
  assert.equal(sale.offer.tiles.length, 4);
  assert.deepEqual(sale.preview, blockMean(rgb, SMALL.width, SMALL.height, SMALL.logBlock));
  const r = await verifyHdOffer(z, vkey, sale.offer, expect());
  assert.ok(r.ok);
  assert.equal(r.keyLock, z.keyLock(sale.keySecret));
});

test('after the secret is revealed: the agency decrypts the whole image byte for byte', () => {
  assert.deepEqual(openHdOffer(z, sale.offer, sale.keySecret, agency.sk), rgb);
});

test('decryption refused without the agency key or with another secret', () => {
  assert.throws(() => openHdOffer(z, sale.offer, sale.keySecret, z.newKeyPair().sk), /must match the second item of the permuted state/);
  assert.throws(() => openHdOffer(z, sale.offer, other.keySecret, agency.sk), /must match the second item of the permuted state/);
});

test('refused: swapped tiles', async () => {
  const t = [...sale.offer.tiles];
  [t[1], t[2]] = [t[2]!, t[1]!];
  assert.equal(await reason(withTiles(t)), 'tile 1: out of place');
});

test('refused: omitted, added or duplicated tile', async () => {
  assert.equal(await reason(withTiles(sale.offer.tiles.slice(0, 3))), 'tile count differs');
  assert.equal(await reason(withTiles([...sale.offer.tiles, sale.offer.tiles[0]!])), 'tile count differs');
  const dup = [...sale.offer.tiles];
  dup[3] = dup[2]!;
  assert.equal(await reason(withTiles(dup)), 'tile 3: out of place');
});

test('refused: valid tile substituted from another sale (another secret)', async () => {
  const t = [...sale.offer.tiles];
  t[2] = other.offer.tiles[2]!;
  assert.equal(await reason(withTiles(t)), 'tile 2: other release secret');
});

test('refused: substituted tile with a rewritten lock (invalid proof)', async () => {
  const t = [...sale.offer.tiles];
  const foreign = other.offer.tiles[2]!;
  const signals = [...foreign.publicSignals];
  signals[4] = sale.offer.tiles[2]!.publicSignals[4]!;
  signals[7] = sale.offer.tiles[2]!.publicSignals[7]!;
  signals[8] = sale.offer.tiles[2]!.publicSignals[8]!;
  t[2] = { ...foreign, publicSignals: signals };
  // Its preview commitment still describes the other photo.
  assert.equal(await reason(withTiles(t)), 'tile 2: preview differs from the one shown');
  assert.equal(await reason(withTiles(t), { ...expect(), preview: previewWithTile(2) }), 'tile 0: sale binding differs');
});

test('refused: altered ciphertext, different preview, another agency, other terms, another network', async () => {
  const t = [...sale.offer.tiles];
  const ct = [...t[0]!.ciphertext];
  ct[3] = (BigInt(ct[3]!) + 1n).toString();
  t[0] = { ...t[0]!, ciphertext: ct };
  assert.equal(await reason(withTiles(t)), 'tile 0: ciphertext does not match its commitment');
  const preview = new Uint8Array(sale.preview);
  preview[preview.length - 1] = preview.at(-1)! ^ 1;
  assert.equal(await reason(sale.offer, { ...expect(), preview }), 'tile 3: preview differs from the one shown');
  assert.equal(await reason(sale.offer, { ...expect(), buyerPk: z.newKeyPair().pk }), 'sealed for another recipient');
  assert.equal(await reason(sale.offer, { ...expect(), offerBinding: BINDING + 1n }), 'tile 0: sale binding differs');
  assert.equal(await reason(sale.offer, { ...expect(), networkId: networkId('Public Global Stellar Network ; September 2015') }), 'tile 0: sale binding differs');
  assert.equal(await reason(sale.offer, { ...expect(), geometry: { ...SMALL, logBlock: 1 } }), 'geometry differs');
});

test('refused: altered Groth16 proof of one tile', async () => {
  const t = [...sale.offer.tiles];
  const p = t[1]!.proof;
  t[1] = { ...t[1]!, proof: { ...p, pi_a: p.pi_c, pi_c: p.pi_a } };
  assert.equal(await reason(withTiles(t)), 'tile 1: invalid Groth16 proof');
});

test('refused: a ciphertext the hash accepts but decryption would not', async () => {
  assert.equal(tileCiphertextLength(HD_1080P), 895);
  assert.equal(sale.offer.tiles[0]!.ciphertext.length, tileCiphertextLength(SMALL));
  const withCiphertext = (ciphertext: string[]) => withTiles([{ ...sale.offer.tiles[0]!, ciphertext }, ...sale.offer.tiles.slice(1)]);
  const ct = sale.offer.tiles[0]!.ciphertext;
  const commitment = (c: string[]) => z.hasher.ciphertextCommitment(c.map(BigInt));

  // Same commitment, so only the explicit checks stand between the agency and an unopenable photo.
  const padded = [...ct, '0'];
  assert.equal(commitment(padded), commitment(ct));
  assert.throws(() => openHdOffer(z, withCiphertext(padded), sale.keySecret, agency.sk));
  assert.equal(await reason(withCiphertext(padded)), 'tile 0: wrong ciphertext length');

  const shifted = [(BigInt(ct[0]!) + FR).toString(), ...ct.slice(1)];
  assert.equal(commitment(shifted), commitment(ct));
  assert.equal(await reason(withCiphertext(shifted)), 'tile 0: non-canonical field element');
  assert.equal(await reason(withCiphertext([`0${ct[0]}`, ...ct.slice(1)])), 'tile 0: non-canonical field element');
  assert.equal(await reason({ ...sale.offer, keyLock: (BigInt(sale.offer.keyLock) + FR).toString() }), 'keys are not canonical field elements');
  // A key that is not a number at all is refused the same way, instead of throwing.
  assert.equal(await reason({ ...sale.offer, keyLock: 'abc' }), 'keys are not canonical field elements');
});

test('refused: one tile sealed to another agency or under another ephemeral key', async () => {
  const signalsWith = (at: number) => {
    const signals = [...sale.offer.tiles[3]!.publicSignals];
    signals[at] = (BigInt(signals[at]!) ^ 1n).toString();
    return withTiles([...sale.offer.tiles.slice(0, 3), { ...sale.offer.tiles[3]!, publicSignals: signals }]);
  };
  for (const at of [5, 6]) assert.equal(await reason(signalsWith(at)), 'tile 3: sealed for another recipient');
  for (const at of [7, 8]) assert.equal(await reason(signalsWith(at)), 'tile 3: other ephemeral key');
});

/** The shown preview with tile `i`'s part taken from the other sale, so only the binding can catch the swap. */
function previewWithTile(i: number): Uint8Array {
  const mixed = new Uint8Array(sale.preview);
  const pw = SMALL.width >> SMALL.logBlock;
  const tw = SMALL.tileW >> SMALL.logBlock;
  const th = SMALL.tileH >> SMALL.logBlock;
  const x0 = (i % (SMALL.width / SMALL.tileW)) * tw;
  const y0 = Math.floor(i / (SMALL.width / SMALL.tileW)) * th;
  for (let y = y0; y < y0 + th; y++) mixed.set(other.preview.subarray((y * pw + x0) * 3, (y * pw + x0 + tw) * 3), (y * pw + x0) * 3);
  return mixed;
}
