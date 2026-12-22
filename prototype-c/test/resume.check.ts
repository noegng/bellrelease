import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claimBudget } from '../src/hd/claim-fee.ts';
import { fundingStatus } from '../src/hd/escrow.ts';

test('claim budget covers the recorded spike with 10 XLM and increases on retry', () => {
  const first = claimBudget(133_698_010, 100_000_000n, false);
  const retry = claimBudget(133_698_010, 100_000_000n, true);
  assert.ok(first.ok && first.resourceFee >= 5_515_307);
  assert.ok(retry.ok && retry.resourceFee > first.resourceFee && retry.resourceFee < 80_000_000);
  assert.deepEqual(claimBudget(133_698_010, 30_010_000n, true), { ok: true, resourceFee: 10_000_000 });
  assert.equal(claimBudget(133_698_010, 20_000_000n, false).ok, false);
});

test('late funding reports ledger state and refuses a different sale', () => {
  const binding = Buffer.alloc(32, 1);
  for (const state of ['Funded', 'ClaimLocked', 'Claimed', 'Refunded'] as const) {
    assert.match(fundingStatus({ state, saleBinding: binding }, binding), new RegExp(state));
    assert.throws(() => fundingStatus({ state, saleBinding: binding }, Buffer.alloc(32)), /different/);
  }
});
