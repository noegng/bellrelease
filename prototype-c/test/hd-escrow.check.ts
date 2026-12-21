import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { fundingDecision, hdFundArgs, parseHdDeal } from '../src/hd/escrow.ts';
import type { HdCheck } from '../src/hd/buyer.ts';

const verified: Extract<HdCheck, { ok: true }> = { ok: true, keyLock: 77n, manifestRoot: Buffer.alloc(32, 7), saleBinding: 0x1234n, tileCount: 225 };
const terms = {
  contract: 'CDAMK6EQSNI6QK42TTL7PGEXFO5VRSJI2KY357ZV5XBJ62HPXDYY7GPA',
  dealId: 1n,
  seller: 'GCK5643QC7US7IBDLIOQANFBGRSLMMC2FKGTENOD755X2LDUVEM5NBEB',
  buyer: 'CCZ7XE3MRWV2Y25M3J2NEPM45YL33SB46Q7ZMFPIGPFKAETJ4NPJGQ73',
  thirdParty: 'CBEWJTVP77BY5XCUJX266D2LFVRVBXG765H7YA4M3KLWFWY365IRIAJL',
  token: 'CD6JN3R7ITOYOBM6QRFD3ZWNS4G4H564GUYMJSODBXQYT3TM6UVR5ZMZ',
  amount: 250_000_000n,
  claimDeadlineLedger: 1000,
};

test('arguments de fund_hd tirés uniquement de l’offre vérifiée (verrou, manifeste, nombre de tuiles)', () => {
  const args = hdFundArgs(terms, verified);
  assert.equal(args.length, 7);
  const offer = scValToNative(args[6]!) as Record<string, unknown>;
  assert.deepEqual(Object.keys(offer), ['key_lock', 'manifest_root', 'tile_count']);
  assert.equal(Buffer.from(offer.key_lock as Buffer).toString('hex'), (77n).toString(16).padStart(64, '0'));
  assert.deepEqual(Buffer.from(offer.manifest_root as Buffer), verified.manifestRoot);
  assert.equal(offer.tile_count, 225);
  assert.equal(scValToNative(args[1]!), 1n);
  assert.equal(scValToNative(args[4]!), 250_000_000n);
  assert.equal(scValToNative(args[5]!), 1000);
});

test('signature refusée si la simulation renvoie une autre liaison de vente (réseau, contrat, termes ou manifeste)', () => {
  assert.deepEqual(fundingDecision(verified, Buffer.from((0x1234n).toString(16).padStart(64, '0'), 'hex')), { sign: true });
  const other = fundingDecision(verified, Buffer.from((0x1235n).toString(16).padStart(64, '0'), 'hex'));
  assert.equal(other.sign, false);
  assert.match((other as { reason: string }).reason, /sale binding/);
  assert.equal(fundingDecision(verified, undefined).sign, false);
});

test('lecture d’un HdDeal du contrat : état, verrou, liaison, manifeste', () => {
  const b = (n: number) => xdr.ScVal.scvBytes(Buffer.alloc(32, n));
  const entry = (k: string, v: xdr.ScVal) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val: v });
  const deal = xdr.ScVal.scvMap([
    entry('amount', nativeToScVal(250_000_000n, { type: 'i128' })),
    entry('buyer', nativeToScVal(terms.buyer, { type: 'address' })),
    entry('claim_deadline', nativeToScVal(1000, { type: 'u32' })),
    entry('key_secret', xdr.ScVal.scvVoid()),
    entry('offer', xdr.ScVal.scvMap([entry('key_lock', b(1)), entry('manifest_root', b(2)), entry('tile_count', nativeToScVal(225, { type: 'u32' }))])),
    entry('reveal_deadline', xdr.ScVal.scvVoid()),
    entry('sale_binding', b(3)),
    entry('seller', nativeToScVal(terms.seller, { type: 'address' })),
    entry('state', xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Funded')])),
    entry('token', nativeToScVal(terms.token, { type: 'address' })),
  ]);
  const d = parseHdDeal(deal);
  assert.equal(d.state, 'Funded');
  assert.equal(d.keyLock, BigInt('0x' + '01'.repeat(32)));
  assert.deepEqual(d.manifestRoot, Buffer.alloc(32, 2));
  assert.deepEqual(d.saleBinding, Buffer.alloc(32, 3));
  assert.equal(d.tileCount, 225);
  assert.equal(d.amount, 250_000_000n);
  assert.equal(d.keySecret, undefined);
});
