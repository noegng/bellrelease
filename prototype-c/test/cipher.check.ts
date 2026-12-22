import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decodePngRgb } from '../src/png.ts';
import { packBytes, unpackBytes } from '../src/field.ts';
import { ORIGINAL_PNG } from '../src/paths.ts';
import { createZkcp } from '../src/zkcp.ts';

const { rgb } = decodePngRgb(readFileSync(ORIGINAL_PNG));

test('pack/unpack 31 bytes per element: 27,648 bytes ↔ 892 elements', () => {
  const chunks = packBytes(rgb);
  assert.equal(chunks.length, 892);
  assert.deepEqual(unpackBytes(chunks, rgb.length), rgb);
  assert.throws(() => unpackBytes([...chunks.slice(0, -1), 1n << 248n], rgb.length), /does not encode/);
});

test('Baby Jubjub ECDH: seller and agency derive the same secret', async () => {
  const z = await createZkcp();
  const seller = z.newKeyPair();
  const buyer = z.newKeyPair();
  assert.deepEqual(z.ecdh(seller.sk, buyer.pk), z.ecdh(buyer.sk, seller.pk));
});

test('Poseidon encryption: only the agency with the revealed key recovers the exact bytes', async () => {
  const z = await createZkcp();
  const buyer = z.newKeyPair();
  const sealed = z.seal(rgb, buyer.pk);
  assert.equal(sealed.ciphertext.length, 895);
  assert.equal(sealed.keyLock, z.keyLock(sealed.secrets.keySecret));

  const opened = z.open(sealed.ciphertext, sealed.ephPk, sealed.secrets.keySecret, buyer.sk, rgb.length);
  assert.deepEqual(opened, rgb);

  const otherAgency = z.newKeyPair();
  assert.throws(() => z.open(sealed.ciphertext, sealed.ephPk, sealed.secrets.keySecret, otherAgency.sk, rgb.length));
  assert.throws(() => z.open(sealed.ciphertext, sealed.ephPk, z.randomFieldElement(), buyer.sk, rgb.length));
  const tampered = [...sealed.ciphertext];
  tampered[10] = (tampered[10]! + 1n);
  assert.throws(() => z.open(tampered, sealed.ephPk, sealed.secrets.keySecret, buyer.sk, rgb.length));
});

test('the revealed key alone does not decrypt (an observer without the agency key fails)', async () => {
  const z = await createZkcp();
  const buyer = z.newKeyPair();
  const sealed = z.seal(rgb, buyer.pk);
  const observer = z.newKeyPair();
  assert.throws(() => z.open(sealed.ciphertext, sealed.ephPk, sealed.secrets.keySecret, observer.sk, rgb.length));
});
