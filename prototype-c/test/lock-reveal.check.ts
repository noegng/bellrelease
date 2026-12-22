import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScenario } from '../src/binding.ts';
import { claimStep, revealDecision, retryDecision, sellerStep, type ObservedDeal } from '../src/seller.ts';

// Two-step claim: the seller locks (no secret) and reveals only once the lock is final on chain.
const terms = loadScenario();
const keyLock = 123n;
const SAFETY = 60;
const base = (): ObservedDeal => ({
  state: 'Funded',
  seller: terms.seller,
  buyer: terms.buyer,
  token: terms.token,
  amount: terms.amount,
  claimDeadlineLedger: terms.claimDeadlineLedger,
  keyLock,
});
const locked = (revealDeadlineLedger: number): ObservedDeal => ({ ...base(), state: 'ClaimLocked', revealDeadlineLedger });

test('seller: a funded escrow calls for a lock, never a reveal', () => {
  assert.deepEqual(sellerStep(base(), terms, keyLock, 500, SAFETY), { step: 'lock' });
  // The lock carries no secret: it can be attempted until the last ledger of the window.
  assert.deepEqual(sellerStep(base(), terms, keyLock, terms.claimDeadlineLedger, SAFETY), { step: 'lock' });
  assert.deepEqual(sellerStep(base(), terms, keyLock, terms.claimDeadlineLedger + 1, SAFETY), {
    step: 'stop',
    reason: 'claim window closed: never reveal, the agency may refund',
  });
});

test('seller: never locks so early that the lock brings the deadline closer', () => {
  const far = { ...terms, claimDeadlineLedger: 5000 };
  const deal = { ...base(), claimDeadlineLedger: 5000 };
  assert.deepEqual(sellerStep(deal, far, keyLock, 4279, SAFETY), { step: 'stop', reason: 'locking now would shorten the claim window: lock from ledger 4280' });
  assert.deepEqual(sellerStep(deal, far, keyLock, 4280, SAFETY), { step: 'lock' });
});

test('seller: reveals only after a finalized lock, with a margin before the reveal window ends', () => {
  const end = terms.claimDeadlineLedger + 720;
  // After the initial deadline, the lock keeps the reveal safe.
  assert.deepEqual(sellerStep(locked(end), terms, keyLock, terms.claimDeadlineLedger + 10, SAFETY), { step: 'reveal' });
  assert.deepEqual(sellerStep(locked(end), terms, keyLock, end - SAFETY, SAFETY), { step: 'reveal' });
  assert.deepEqual(sellerStep(locked(end), terms, keyLock, end - SAFETY + 1, SAFETY), { step: 'stop', reason: 'too close to the reveal deadline' });
  assert.deepEqual(revealDecision(locked(end), terms, keyLock, end - SAFETY + 1, SAFETY), { reveal: false, reason: 'too close to the reveal deadline' });
});

test('seller: no lock or reveal if the on-chain terms differ from the offer', () => {
  assert.deepEqual(sellerStep({ ...base(), amount: terms.amount - 1n }, terms, keyLock, 500, SAFETY), { step: 'stop', reason: 'amount differs from the offer' });
  assert.deepEqual(sellerStep({ ...locked(2000), keyLock: 1n }, terms, keyLock, 500, SAFETY), { step: 'stop', reason: 'keyLock differs from the offer' });
  assert.deepEqual(sellerStep({ ...locked(2000), revealDeadlineLedger: undefined }, terms, keyLock, 500, SAFETY), { step: 'stop', reason: 'locked escrow without reveal deadline' });
});

test('seller: escrow missing (payment failed), paid or refunded → stop', () => {
  for (const state of ['Missing', 'Claimed', 'Refunded'] as const) {
    assert.deepEqual(sellerStep({ ...base(), state }, terms, keyLock, 500, SAFETY), { step: 'stop', reason: `escrow is ${state}` });
  }
});

test('recovery: after a failed or delayed reveal, retry while the window is open', () => {
  const end = 2000;
  assert.deepEqual(retryDecision({ ...base(), state: 'Claimed' }, 1500), { next: 'done' });
  assert.deepEqual(retryDecision(locked(end), end), { next: 'retry' });
  assert.deepEqual(retryDecision(locked(end), end + 1), { next: 'lost', reason: 'reveal window missed: key public, agency may refund' });
  assert.deepEqual(retryDecision({ ...base(), state: 'Refunded' }, end + 5), { next: 'lost', reason: 'escrow is Refunded' });
});

test('claim command: once the key was sent, it retries inside the safety margin instead of calling the key private', () => {
  const end = terms.claimDeadlineLedger + 720;
  const late = end - 10;
  assert.deepEqual(claimStep(locked(end), terms, keyLock, late, SAFETY, false), { step: 'stop', reason: 'too close to the reveal deadline' });
  assert.deepEqual(claimStep(locked(end), terms, keyLock, late, SAFETY, true), { step: 'reveal' });
  assert.deepEqual(claimStep(locked(end), terms, keyLock, end + 1, SAFETY, true), { step: 'lost', reason: 'reveal window missed: key public, agency may refund' });
  assert.deepEqual(claimStep(base(), terms, keyLock, 500, SAFETY, false), { step: 'lock' });
});

test('claim command: a payment that landed late is reported as paid, only for this sale', () => {
  const paid = { ...locked(2000), state: 'Claimed' as const };
  assert.deepEqual(claimStep(paid, terms, keyLock, 1500, SAFETY, true), { step: 'paid' });
  assert.deepEqual(claimStep(paid, terms, keyLock, 1500, SAFETY, false), { step: 'paid' });
  assert.deepEqual(claimStep({ ...paid, seller: terms.buyer }, terms, keyLock, 1500, SAFETY, true), { step: 'stop', reason: 'escrow is Claimed' });
});
