import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { wtns } from 'snarkjs';
import { compileTileCircuit } from '../src/hd/circuit.ts';
import { saleBinding, sealHd, tileWitness, type HdSealed } from '../src/hd/sale.ts';
import { createZkcp, type Zkcp } from '../src/zkcp.ts';

// Small instance of the very same tile template: 16×8 image, 8×4 tiles, 4×4 preview blocks.
const G = { width: 16, height: 8, tileW: 8, tileH: 4, logBlock: 2 };
let wasm = '';
let z: Zkcp;

before(async () => {
  wasm = compileTileCircuit({ name: 'zkcp_tile_8x4', geometry: G, r1cs: false }).wasm;
  z = await createZkcp();
});

function scenario() {
  const rgb = new Uint8Array(randomBytes(G.width * G.height * 3));
  const buyer = z.newKeyPair();
  const sealed = sealHd(z, rgb, G, buyer.pk);
  const binding = saleBinding(Buffer.alloc(32, 1), 123n, Buffer.alloc(32, 7));
  return { rgb, buyer, sealed, binding };
}

const accepts = (input: Record<string, unknown>) => wtns.calculate(input, wasm, { type: 'mem' });
const refusedBy = (input: Record<string, unknown>, template: RegExp) => assert.rejects(accepts(input), template);
const witness = (s: { rgb: Uint8Array; sealed: HdSealed; binding: bigint }, i: number) => tileWitness(z, s.rgb, s.sealed, i, s.binding);

test('valid witness for every tile: ciphertext, original, preview, lock, recipient, position and sale agree', async () => {
  const s = scenario();
  for (let i = 0; i < 4; i++) await accepts(witness(s, i));
});

test('refused: tile changed by one byte', async () => {
  const s = scenario();
  const input = witness(s, 2);
  const rgb = input.rgb as string[];
  rgb[5] = String((Number(rgb[5]) + 1) % 256);
  await refusedBy(input, /BlockMeanBound/);
});

test('refused: preview of another tile', async () => {
  const s = scenario();
  const input = witness(s, 0);
  input.previewCommitment = witness(s, 1).previewCommitment;
  await refusedBy(input, /BlockMeanBound/);
});

test('refused: tile ciphertext claimed at another position (key derived from the index)', async () => {
  const s = scenario();
  const input = witness(s, 1);
  input.tileIndex = '0';
  await refusedBy(input, /PoseidonCipherCheck/);
});

test('refused: key lock of another secret', async () => {
  const s = scenario();
  const input = witness(s, 0);
  input.keyLock = z.keyLock(z.randomFieldElement()).toString();
  await refusedBy(input, /ZkcpTile/);
});

test('refused: tile sealed for another agency', async () => {
  const s = scenario();
  const input = witness(s, 3);
  input.buyerPk = z.newKeyPair().pk.map(String);
  await refusedBy(input, /PoseidonCipherCheck/);
});

test('refused: altered ciphertext commitment', async () => {
  const s = scenario();
  const input = witness(s, 0);
  input.ctCommitment = (BigInt(input.ctCommitment as string) + 1n).toString();
  await refusedBy(input, /ZkcpTile/);
});
