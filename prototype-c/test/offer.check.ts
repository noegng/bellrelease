import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadScenario } from '../src/binding.ts';
import { verifyOffer } from '../src/buyer.ts';
import { revealDecision, type ObservedDeal, type PublicOffer } from '../src/seller.ts';
import { createZkcp, type PubKey, type Zkcp } from '../src/zkcp.ts';
import { EXISTING_PUBLIC_JSON, FIXTURES_DIR } from '../src/paths.ts';

// Committed public offer produced by `pnpm e2e --write-fixture` (real Groth16 proof over the 128×72 photo).
const offer = JSON.parse(readFileSync(join(FIXTURES_DIR, 'offer.json'), 'utf8')) as PublicOffer;
const vkey = JSON.parse(readFileSync(join(FIXTURES_DIR, 'vkey.json'), 'utf8'));
const [orig, preview] = (JSON.parse(readFileSync(EXISTING_PUBLIC_JSON, 'utf8')) as string[]).map(BigInt) as [bigint, bigint];
const terms = loadScenario();
const buyerPk: PubKey = [BigInt(offer.publicSignals[4]!), BigInt(offer.publicSignals[5]!)];
let z: Zkcp;
before(async () => {
  z = await createZkcp();
});
// snarkjs keeps a bn128 worker pool alive; release it so the test process exits.
after(async () => {
  await (globalThis as { curve_bn128?: { terminate(): Promise<void> } }).curve_bn128?.terminate();
});

const expect = () => ({ buyerPk, previewCommitment: preview, origCommitment: orig, terms });
const reason = async (o: PublicOffer, e = expect()) => {
  const r = await verifyOffer(z, vkey, o, e);
  return r.ok ? 'ok' : r.reason;
};

test('offre réelle 128×72 : preuve Groth16 valide pour l’agence, l’aperçu existant et les termes', async () => {
  assert.equal(offer.ciphertext.length, 895);
  assert.equal(await reason(offer), 'ok');
});

test('agence : refuse un chiffré substitué', async () => {
  const ct = [...offer.ciphertext];
  ct[100] = (BigInt(ct[100]!) + 1n).toString();
  assert.equal(await reason({ ...offer, ciphertext: ct }), 'ciphertext does not match its commitment');
});

test('agence : refuse une offre scellée pour une autre clé', async () => {
  assert.equal(await reason(offer, { ...expect(), buyerPk: z.newKeyPair().pk }), 'sealed for another recipient');
});

test('agence : refuse si l’aperçu ou l’original diffèrent de ceux montrés', async () => {
  assert.equal(await reason(offer, { ...expect(), previewCommitment: orig }), 'preview differs from the one shown');
  assert.equal(await reason(offer, { ...expect(), origCommitment: preview }), 'original differs');
});

test('agence : refuse des termes différents (prix, échéance)', async () => {
  assert.equal(await reason(offer, { ...expect(), terms: { ...terms, amount: terms.amount + 1n } }), 'deal terms differ');
  assert.equal(await reason(offer, { ...expect(), terms: { ...terms, claimDeadlineLedger: 999 } }), 'deal terms differ');
});

test('agence : refuse une preuve altérée ou un verrou de clé substitué', async () => {
  const swapped = { ...offer, proof: { ...offer.proof, pi_a: offer.proof.pi_c, pi_c: offer.proof.pi_a } };
  assert.equal(await reason(swapped), 'invalid Groth16 proof');
  const signals = [...offer.publicSignals];
  signals[3] = z.keyLock(42n).toString();
  assert.equal(await reason({ ...offer, publicSignals: signals }), 'invalid Groth16 proof');
});

// ------------------------------------------------------------ seller reveal guard (visibility before finality)

const keyLock = BigInt(offer.publicSignals[3]!);
const funded = (): ObservedDeal => ({
  state: 'Funded',
  seller: terms.seller,
  buyer: terms.buyer,
  token: terms.token,
  amount: terms.amount,
  claimDeadlineLedger: terms.claimDeadlineLedger,
  keyLock,
});

test('vendeur : révèle seulement si l’escrow est financé aux termes exacts et loin de l’échéance', () => {
  assert.deepEqual(revealDecision(funded(), terms, keyLock, 500, 60), { reveal: true });
  assert.deepEqual(revealDecision(funded(), terms, keyLock, terms.claimDeadlineLedger - 60, 60), { reveal: true });
  assert.deepEqual(revealDecision(funded(), terms, keyLock, terms.claimDeadlineLedger - 59, 60), { reveal: false, reason: 'too close to the claim deadline' });
});

test('vendeur : ne révèle pas si le paiement a échoué ou si l’escrow diffère', () => {
  assert.deepEqual(revealDecision({ ...funded(), state: 'Missing' }, terms, keyLock, 500, 60), { reveal: false, reason: 'escrow is Missing' });
  assert.deepEqual(revealDecision({ ...funded(), state: 'Refunded' }, terms, keyLock, 500, 60), { reveal: false, reason: 'escrow is Refunded' });
  assert.deepEqual(revealDecision({ ...funded(), amount: terms.amount - 1n }, terms, keyLock, 500, 60), { reveal: false, reason: 'amount differs from the offer' });
  assert.deepEqual(revealDecision({ ...funded(), seller: terms.thirdParty }, terms, keyLock, 500, 60), { reveal: false, reason: 'seller differs from the offer' });
  assert.deepEqual(revealDecision({ ...funded(), keyLock: keyLock + 1n }, terms, keyLock, 500, 60), { reveal: false, reason: 'keyLock differs from the offer' });
});
