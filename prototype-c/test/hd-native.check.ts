import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { groth16 } from 'snarkjs';
import { verifyHdOffer } from '../src/hd/buyer.ts';
import { startNativeProver, type NativeProver } from '../src/hd/native.ts';
import { createHdOffer } from '../src/hd/offer.ts';
import { saleBinding, sealHd, tileSignals, tilePublic, tileWitness } from '../src/hd/sale.ts';
import { blockMean } from '../src/hd/tiles.ts';
import { createZkcp, type Zkcp } from '../src/zkcp.ts';
import { SMALL, smallTileSetup } from './hd-setup.ts';

// Native Groth16 prover (prover/, arkworks) on the small tile circuit: same zkey as snarkjs, proofs checked
// by snarkjs `groth16.verify` with the exported verification key.
let z: Zkcp;
let setup: Awaited<ReturnType<typeof smallTileSetup>>;
let prover: NativeProver;

before(async () => {
  z = await createZkcp();
  setup = await smallTileSetup();
  prover = await startNativeProver({ wasm: setup.wasm, zkey: setup.zkey });
});
after(async () => {
  prover?.close();
  await (globalThis as { curve_bn128?: { terminate(): Promise<void> } }).curve_bn128?.terminate();
});

function sale() {
  const rgb = new Uint8Array(randomBytes(SMALL.width * SMALL.height * 3));
  const agency = z.newKeyPair();
  const sealed = sealHd(z, rgb, SMALL, agency.pk);
  return { rgb, agency, sealed, binding: saleBinding(Buffer.alloc(32, 1), 0xb1d1n, Buffer.alloc(32, 7)) };
}

test('preuve native de chaque tuile acceptée par snarkjs, entrées publiques attendues', async () => {
  const s = sale();
  for (let i = 0; i < 4; i++) {
    const { proof, publicSignals } = await prover.prove(tileWitness(z, s.rgb, s.sealed, i, s.binding));
    assert.deepEqual(publicSignals, tileSignals(s.sealed, tilePublic(z, s.rgb, s.sealed, i), s.binding));
    assert.equal(await groth16.verify(setup.vkey, publicSignals, proof), true, `tile ${i}`);
  }
});

test('aléa frais par preuve : deux preuves du même témoin diffèrent et sont toutes deux valides', async () => {
  const s = sale();
  const input = tileWitness(z, s.rgb, s.sealed, 1, s.binding);
  const [p, q] = await Promise.all([prover.prove(input), prover.prove(input)]);
  assert.notDeepEqual(p.proof.pi_a, q.proof.pi_a);
  assert.notDeepEqual(p.proof.pi_c, q.proof.pi_c);
  assert.equal(await groth16.verify(setup.vkey, p.publicSignals, p.proof), true);
  assert.equal(await groth16.verify(setup.vkey, q.publicSignals, q.proof), true);
});

test('refusé : preuve native rejouée avec une entrée publique modifiée', async () => {
  const s = sale();
  const { proof, publicSignals } = await prover.prove(tileWitness(z, s.rgb, s.sealed, 0, s.binding));
  const tampered = [...publicSignals];
  tampered[9] = (BigInt(tampered[9]!) + 1n).toString();
  assert.equal(await groth16.verify(setup.vkey, tampered, proof), false);
});

test('refusé avant toute preuve : témoin incohérent (tuile retouchée), le prouveur reste disponible', async () => {
  const s = sale();
  const input = tileWitness(z, s.rgb, s.sealed, 2, s.binding);
  const rgb = [...(input.rgb as string[])];
  rgb[0] = String((Number(rgb[0]) + 1) % 256);
  await assert.rejects(prover.prove({ ...input, rgb }), /Assert Failed|Error in template/);
  const ok = await prover.prove(tileWitness(z, s.rgb, s.sealed, 2, s.binding));
  assert.equal(await groth16.verify(setup.vkey, ok.publicSignals, ok.proof), true);
});

test('offre complète prouvée en natif et acceptée par la vérification agence', async () => {
  const s = sale();
  const binding = 0xb1d1n;
  const network = Buffer.alloc(32, 1);
  const { offer, preview } = await createHdOffer(z, s.rgb, SMALL, s.agency.pk, network, binding, { prove: (input) => prover.prove(input), concurrency: 2 });
  assert.deepEqual(preview, blockMean(s.rgb, SMALL.width, SMALL.height, SMALL.logBlock));
  const check = await verifyHdOffer(z, setup.vkey, offer, { buyerPk: s.agency.pk, networkId: network, offerBinding: binding, geometry: SMALL, preview });
  assert.equal(check.ok, true, check.ok ? '' : check.reason);
});
