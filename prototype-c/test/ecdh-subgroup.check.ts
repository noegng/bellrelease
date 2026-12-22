import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildBabyjub, type BabyJub, type Point } from 'circomlibjs';
import { groth16, wtns } from 'snarkjs';
import { loadScenario } from '../src/binding.ts';
import { verifyOffer } from '../src/buyer.ts';
import { compileCircuit } from '../src/circuit.ts';
import { FR, packBytes } from '../src/field.ts';
import { openHdOffer, verifyHdOffer, type HdExpect } from '../src/hd/buyer.ts';
import { createHdOffer, type HdOffer } from '../src/hd/offer.ts';
import { decryptTile, encryptTile, manifestRoot, networkId, saleBinding, sealHd, tileKey, tilePublic, tileWitness, type HdSealed } from '../src/hd/sale.ts';
import { blockMean, cropTile, placeTile, tileCount } from '../src/hd/tiles.ts';
import { EXISTING_PUBLIC_JSON, FIXTURES_DIR } from '../src/paths.ts';
import type { PublicOffer } from '../src/seller.ts';
import { CIPHER_NONCE, createZkcp, padding, type KeyPair, type PubKey, type Zkcp } from '../src/zkcp.ts';
import { poseidonEncrypt } from '@zk-kit/poseidon-cipher';
import { SMALL, smallTileSetup } from './hd-setup.ts';

// Committed 128×72 fixture for legacy verifyOffer checks.
const legacyOffer = JSON.parse(readFileSync(join(FIXTURES_DIR, 'offer.json'), 'utf8')) as PublicOffer;
const legacyVkey = JSON.parse(readFileSync(join(FIXTURES_DIR, 'vkey.json'), 'utf8'));
const [legacyOrig, legacyPreview] = (JSON.parse(readFileSync(EXISTING_PUBLIC_JSON, 'utf8')) as string[]).map(BigInt) as [bigint, bigint];
const legacyTerms = loadScenario();
const legacyBuyerPk: PubKey = [BigInt(legacyOffer.publicSignals[4]!), BigInt(legacyOffer.publicSignals[5]!)];

const BINDING = 0xb1d1n;
const NETWORK = networkId('Test SDF Network ; September 2015');

let z: Zkcp;
let bj: BabyJub;
let vkey: unknown;
let prove: (input: Record<string, unknown>) => ReturnType<typeof groth16.fullProve>;
let legacyWasm = '';
let agency: KeyPair;
let rgb: Uint8Array;
let validSale: Awaited<ReturnType<typeof createHdOffer>>;

interface BadPoint {
  label: string;
  pk: PubKey;
  pattern: RegExp;
}

let badPoints: BadPoint[] = [];

before(async () => {
  z = await createZkcp();
  bj = await buildBabyjub();
  const setup = await smallTileSetup();
  vkey = setup.vkey;
  prove = (input) => groth16.fullProve(input, setup.wasm, setup.zkey);
  legacyWasm = compileCircuit({ name: 'zkcp_photo_4x2_ecdh', width: 4, height: 2, r1cs: false }).wasm;

  agency = z.newKeyPair();
  rgb = new Uint8Array(randomBytes(SMALL.width * SMALL.height * 3));
  validSale = await createHdOffer(z, rgb, SMALL, agency.pk, NETWORK, BINDING, { prove, concurrency: 1 });

  // Derive known Baby Jubjub small-order (2, 4, 8) and cofactor-polluted points directly from circomlibjs.
  const toPub = (p: Point): PubKey => [bj.F.toObject(p[0]), bj.F.toObject(p[1])];
  const rawBj = bj as unknown as {
    Generator: Point;
    addPoint(a: Point, b: Point): Point;
  };
  const ord8 = bj.mulPointEscalar(rawBj.Generator, bj.subOrder);
  const ord4 = rawBj.addPoint(ord8, ord8);
  const ord2 = rawBj.addPoint(ord4, ord4);
  const mixed = rawBj.addPoint(bj.Base8, ord2);

  badPoints = [
    { label: 'identity (0, 1)', pk: [0n, 1n], pattern: /identity/i },
    { label: 'outside the field range (FR, 1)', pk: [FR, 1n], pattern: /field range/i },
    { label: 'off the curve (1, 2)', pk: [1n, 2n], pattern: /not on Baby Jubjub/i },
    { label: 'order 2 (0, -1)', pk: toPub(ord2), pattern: /prime-order subgroup/i },
    { label: 'order 4', pk: toPub(ord4), pattern: /prime-order subgroup/i },
    { label: 'order 8', pk: toPub(ord8), pattern: /prime-order subgroup/i },
    { label: 'nonzero cofactor (Base8 + order 2)', pk: toPub(mixed), pattern: /prime-order subgroup/i },
  ];
});

after(async () => {
  await (globalThis as { curve_bn128?: { terminate(): Promise<void> } }).curve_bn128?.terminate();
});

const hdExpect = (preview = validSale.preview, buyerPk = agency.pk): HdExpect => ({
  buyerPk,
  networkId: NETWORK,
  offerBinding: BINDING,
  geometry: SMALL,
  preview,
});

function mutateHdEphPk(offer: HdOffer, pk: PubKey): HdOffer {
  const s = pk.map(String);
  return {
    ...offer,
    ephPk: s,
    tiles: offer.tiles.map((tile) => {
      const publicSignals = [...tile.publicSignals];
      publicSignals[7] = s[0]!;
      publicSignals[8] = s[1]!;
      return { ...tile, publicSignals };
    }),
  };
}

function mutateLegacyEphPk(offer: PublicOffer, pk: PubKey): PublicOffer {
  const publicSignals = [...offer.publicSignals];
  publicSignals[6] = pk[0].toString();
  publicSignals[7] = pk[1].toString();
  return { ...offer, publicSignals };
}

test('real HD flaw: a malicious seller forges 4 valid Groth16 proofs with ephSk=0 / ephPk=(0,1), an observer decrypts the photo, verifyHdOffer must refuse', async () => {
  const keySecret = z.randomFieldElement();
  const keyLock = z.keyLock(keySecret);
  const identity: PubKey = [0n, 1n];
  const n = tileCount(SMALL);

  // Malicious seller bypasses honest sealHd: uses ephSk = 0 -> ephPk = (0, 1), shared = (0, 1).
  const ciphertexts = Array.from({ length: n }, (_, i) =>
    encryptTile(tileKey(z, identity, keySecret, i), cropTile(rgb, SMALL, i)),
  );
  const forgedSealed: HdSealed = {
    geometry: SMALL,
    keyLock,
    buyerPk: agency.pk,
    ephPk: identity,
    ciphertexts,
    secrets: { keySecret, eph: { sk: 0n, pk: identity } },
  };
  const publics = Array.from({ length: n }, (_, i) => tilePublic(z, rgb, forgedSealed, i));
  const root = manifestRoot(forgedSealed, publics);
  const binding = saleBinding(NETWORK, BINDING, root);

  const tiles = [];
  for (let i = 0; i < n; i++) {
    const { proof, publicSignals } = await prove(tileWitness(z, rgb, forgedSealed, i, binding, publics[i]), );
    // Proof IS genuinely valid under Groth16: the circuit allows ephSk = 0 -> ephPk = (0, 1).
    assert.equal(await groth16.verify(vkey, publicSignals, proof), true);
    tiles.push({ ciphertext: ciphertexts[i]!.map(String), proof, publicSignals });
  }
  const forgedOffer: HdOffer = {
    geometry: SMALL,
    keyLock: keyLock.toString(),
    buyerPk: agency.pk.map(String),
    ephPk: identity.map(String),
    manifestRoot: root.toString('hex'),
    tiles,
  };
  const preview = blockMean(rgb, SMALL.width, SMALL.height, SMALL.logBlock);

  // Confirm confidentiality is completely broken: any observer without agency.sk recovers the photo using shared = (0, 1).
  const stolen = new Uint8Array(rgb.length);
  for (let i = 0; i < n; i++) {
    placeTile(stolen, SMALL, i, decryptTile(tileKey(z, identity, keySecret, i), ciphertexts[i]!, SMALL.tileW * SMALL.tileH * 3));
  }
  assert.deepEqual(stolen, rgb);

  // Buyer verification MUST reject this Groth16-valid offer with an explicit ephemeral-key reason.
  const check = await verifyHdOffer(z, vkey, forgedOffer, hdExpect(preview));
  assert.equal(check.ok, false, 'verifyHdOffer must reject ephPk = (0, 1) even when Groth16 proofs verify');
  if (!check.ok) assert.match(check.reason, /ephemeral public key.*identity/i);
});

test('real flaw in the 128×72 circuit (ZkcpPhoto): the witness ephSk=0 / ephPk=(0,1) also satisfies the circuit', async () => {
  const smallRgb = new Uint8Array(randomBytes(4 * 2 * 3));
  const keySecret = z.randomFieldElement();
  const identity: PubKey = [0n, 1n];
  const chunks = packBytes(smallRgb);
  const plain = [...chunks, ...Array<bigint>(padding(chunks.length)).fill(0n)];
  const key = z.cipherKey(identity, keySecret);
  const ct = poseidonEncrypt(plain, key, CIPHER_NONCE);

  await wtns.calculate(
    {
      rgb: Array.from(smallRgb, String),
      ciphertext: ct.map(String),
      keySecret: keySecret.toString(),
      ephSk: '0',
      origCommitment: z.hasher.origCommitment(smallRgb).toString(),
      previewCommitment: z.hasher.previewCommitment(blockMean(smallRgb, 4, 2, 1)).toString(),
      ctCommitment: z.hasher.ciphertextCommitment(ct).toString(),
      keyLock: z.keyLock(keySecret).toString(),
      buyerPk: agency.pk.map(String),
      ephPk: ['0', '1'],
      offerBinding: '123456',
    },
    legacyWasm,
    { type: 'mem' },
  );
});

test('HD verifyHdOffer: explicitly rejects an ephPk that is the identity, out of range, off the curve or outside the prime-order subgroup (orders 2, 4, 8, cofactor)', async () => {
  // Valid offer still passes.
  const ok = await verifyHdOffer(z, vkey, validSale.offer, hdExpect());
  assert.equal(ok.ok, true);

  for (const { label, pk, pattern } of badPoints) {
    const mutated = mutateHdEphPk(validSale.offer, pk);
    const r = await verifyHdOffer(z, vkey, mutated, hdExpect());
    assert.equal(r.ok, false, `verifyHdOffer doit rejeter ${label}`);
    if (!r.ok) {
      assert.match(r.reason, /ephemeral public key/i, `${label}: expected a reason about ephPk, got "${r.reason}"`);
      assert.match(r.reason, pattern, `${label}: expected reason ${pattern}, got "${r.reason}"`);
    }
  }
});

test('128×72 protocol verifyOffer: explicitly rejects an ephPk that is the identity, out of range, off the curve or outside the prime-order subgroup before Groth16', async () => {
  const expect = { buyerPk: legacyBuyerPk, previewCommitment: legacyPreview, origCommitment: legacyOrig, terms: legacyTerms };
  const ok = await verifyOffer(z, legacyVkey, legacyOffer, expect);
  assert.equal(ok.ok, true);

  for (const { label, pk, pattern } of badPoints) {
    const mutated = mutateLegacyEphPk(legacyOffer, pk);
    const r = await verifyOffer(z, legacyVkey, mutated, expect);
    assert.equal(r.ok, false, `verifyOffer doit rejeter ${label}`);
    if (!r.ok) {
      assert.match(r.reason, /ephemeral public key/i, `${label}: expected a reason about ephPk, got "${r.reason}"`);
      assert.match(r.reason, pattern, `${label}: expected reason ${pattern}, got "${r.reason}"`);
    }
  }
});

test('seller and buyer ECDH: rejects any invalid public key (buyerPk or ephPk) and any zero scalar', () => {
  const tileBytes = new Uint8Array(randomBytes(4 * 2 * 3));
  for (const { label, pk, pattern } of badPoints) {
    assert.throws(() => z.ecdh(agency.sk, pk), pattern, `z.ecdh doit rejeter ${label}`);
    assert.throws(() => z.seal(tileBytes, pk), pattern, `z.seal doit rejeter buyerPk ${label}`);
    assert.throws(() => sealHd(z, rgb, SMALL, pk), pattern, `sealHd doit rejeter buyerPk ${label}`);
    assert.throws(() => openHdOffer(z, mutateHdEphPk(validSale.offer, pk), validSale.keySecret, agency.sk), pattern, `openHdOffer doit rejeter ephPk ${label}`);
  }
  assert.throws(
    () => z.seal(tileBytes, agency.pk, { keySecret: z.randomFieldElement(), ephSk: 0n }),
    /ephemeral public key.*identity|scalar/i,
  );
  assert.throws(
    () => sealHd(z, rgb, SMALL, agency.pk, { keySecret: z.randomFieldElement(), eph: { sk: 0n, pk: [0n, 1n] } }),
    /ephemeral public key.*identity|scalar/i,
  );
  assert.throws(() => z.ecdh(0n, agency.pk), /identity|scalar/i);
  assert.throws(() => z.ecdh(bj.subOrder, agency.pk), /identity|scalar/i);
});
