import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CLAIM_RESOURCES } from '../src/chain.ts';
import { chooseClaimFee } from '../src/hd/claim-fee.ts';

const RICH = 100_000_000_000n;

test('claim fee: follows today’s storage price and never drops below the measured floor', () => {
  // 22 December 2026, testnet: a sale cost 757,715 stroops at 01:17 UTC and 133,698,010 at 12:53 UTC. A claim then
  // needed 5,515,307 and failed with the fixed fee of 2,000,000, after its key was public.
  const spike = chooseClaimFee(133_698_010, RICH);
  assert.ok(spike.ok && spike.resourceFee >= 5_515_307);
  assert.deepEqual(chooseClaimFee(757_715, RICH), { ok: true, resourceFee: CLAIM_RESOURCES.resourceFee });
});

test('claim fee: a seller who cannot cover it is stopped before the key leaves', () => {
  const poor = chooseClaimFee(133_698_010, 100_000_000n);
  assert.equal(poor.ok, false);
  assert.match(poor.ok ? '' : poor.reason, /network fees/);
});
