import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { compileCircuit } from '../src/circuit.ts';
import { createZkcp, type Zkcp } from '../src/zkcp.ts';
import { witnessInput } from '../src/offer.ts';
import { wtns } from 'snarkjs';

// Small instance (4×2 pixels) of the very same template: fast red/green cycle on every constraint.
const W = 4;
const H = 2;
let wasm = '';
let z: Zkcp;

before(async () => {
  wasm = compileCircuit({ name: 'zkcp_photo_4x2', width: W, height: H, r1cs: false }).wasm;
  z = await createZkcp();
});

function scenario() {
  const rgb = new Uint8Array(randomBytes(W * H * 3));
  const buyer = z.newKeyPair();
  const sealed = z.seal(rgb, buyer.pk);
  const binding = 123456789n;
  return { rgb, buyer, sealed, binding };
}

const accepts = (input: Record<string, unknown>) => wtns.calculate(input, wasm, { type: 'mem' });
const refusedBy = (input: Record<string, unknown>, template: RegExp) => assert.rejects(accepts(input), template);

test('témoin valide : chiffré, original, aperçu, verrou de clé, destinataire et liaison cohérents', async () => {
  const s = scenario();
  await accepts(witnessInput(z, s.rgb, W, H, s.sealed, s.buyer.pk, s.binding));
});

test('refusé : chiffré d’un autre fichier', async () => {
  const s = scenario();
  const other = z.seal(new Uint8Array(randomBytes(W * H * 3)), s.buyer.pk, s.sealed.secrets);
  const input = witnessInput(z, s.rgb, W, H, s.sealed, s.buyer.pk, s.binding);
  input.ciphertext = other.ciphertext.map(String);
  input.ctCommitment = z.hasher.ciphertextCommitment(other.ciphertext).toString();
  await refusedBy(input, /ZkcpPhoto/);
});

test('refusé : original retouché d’un octet (engagement Poseidon inchangé)', async () => {
  const s = scenario();
  const input = witnessInput(z, s.rgb, W, H, s.sealed, s.buyer.pk, s.binding);
  const rgb = input.rgb as string[];
  rgb[0] = String((Number(rgb[0]) + 1) % 256);
  await refusedBy(input, /Resize2x2Bound/);
});

test('refusé : verrou de clé qui ne correspond pas au secret de libération', async () => {
  const s = scenario();
  const input = witnessInput(z, s.rgb, W, H, s.sealed, s.buyer.pk, s.binding);
  input.keyLock = z.keyLock(z.randomFieldElement()).toString();
  await refusedBy(input, /ZkcpPhoto/);
});

test('refusé : chiffré scellé pour une autre agence', async () => {
  const s = scenario();
  const other = z.newKeyPair();
  const input = witnessInput(z, s.rgb, W, H, s.sealed, other.pk, s.binding);
  await refusedBy(input, /PoseidonCipherCheck/);
});

test('refusé : clé éphémère publiée différente de celle utilisée', async () => {
  const s = scenario();
  const input = witnessInput(z, s.rgb, W, H, s.sealed, s.buyer.pk, s.binding);
  input.ephPk = z.newKeyPair().pk.map(String);
  await refusedBy(input, /ZkcpPhoto/);
});

test('refusé : engagement du chiffré altéré', async () => {
  const s = scenario();
  const input = witnessInput(z, s.rgb, W, H, s.sealed, s.buyer.pk, s.binding);
  input.ctCommitment = (BigInt(input.ctCommitment as string) + 1n).toString();
  await refusedBy(input, /ZkcpPhoto/);
});
