import { expect, test } from 'vitest';
import { matchesPayment } from './lib/delivery-payment';

const hash = 'a'.repeat(64);
const receipt = { hash, ledger: 123, amount: 100n };
const tx = { hash, ledger: 123, successful: true };
const transfer = { payerDebited: 100n, sellerCredited: 100n };

test('only the recorded successful payment for the full fee matches', () => {
  expect(matchesPayment(receipt, tx, transfer)).toBe(true);
  for (const change of [{ successful: false }, { hash: 'b'.repeat(64) }, { ledger: 124 }]) {
    expect(matchesPayment(receipt, { ...tx, ...change }, transfer)).toBe(false);
  }
  for (const change of [{payerDebited: 0n}, {sellerCredited: 99n}, {sellerCredited: 101n}]) {
    expect(matchesPayment(receipt, tx, { ...transfer, ...change })).toBe(false);
  }
  expect(matchesPayment({ ...receipt, amount: 0n }, tx, { payerDebited: 0n, sellerCredited: 0n })).toBe(false);
});
