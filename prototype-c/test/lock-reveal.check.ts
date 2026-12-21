import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScenario } from '../src/binding.ts';
import { revealDecision, retryDecision, sellerStep, type ObservedDeal } from '../src/seller.ts';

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

test('vendeur : un séquestre financé appelle un verrou, jamais une révélation', () => {
  assert.deepEqual(sellerStep(base(), terms, keyLock, 500, SAFETY), { step: 'lock' });
  // Le verrou ne transporte aucun secret : il peut être tenté jusqu’au dernier ledger de la fenêtre.
  assert.deepEqual(sellerStep(base(), terms, keyLock, terms.claimDeadlineLedger, SAFETY), { step: 'lock' });
  assert.deepEqual(sellerStep(base(), terms, keyLock, terms.claimDeadlineLedger + 1, SAFETY), {
    step: 'stop',
    reason: 'claim window closed: never reveal, the agency may refund',
  });
});

test('vendeur : révèle seulement après un verrou finalisé, avec une marge avant la fin de la fenêtre de révélation', () => {
  const end = terms.claimDeadlineLedger + 720;
  // Après l’échéance initiale, le verrou garde la révélation sûre.
  assert.deepEqual(sellerStep(locked(end), terms, keyLock, terms.claimDeadlineLedger + 10, SAFETY), { step: 'reveal' });
  assert.deepEqual(sellerStep(locked(end), terms, keyLock, end - SAFETY, SAFETY), { step: 'reveal' });
  assert.deepEqual(sellerStep(locked(end), terms, keyLock, end - SAFETY + 1, SAFETY), { step: 'stop', reason: 'too close to the reveal deadline' });
  assert.deepEqual(revealDecision(locked(end), terms, keyLock, end - SAFETY + 1, SAFETY), { reveal: false, reason: 'too close to the reveal deadline' });
});

test('vendeur : aucun verrou ni révélation si les termes lus sur la chaîne diffèrent de l’offre', () => {
  assert.deepEqual(sellerStep({ ...base(), amount: terms.amount - 1n }, terms, keyLock, 500, SAFETY), { step: 'stop', reason: 'amount differs from the offer' });
  assert.deepEqual(sellerStep({ ...locked(2000), keyLock: 1n }, terms, keyLock, 500, SAFETY), { step: 'stop', reason: 'keyLock differs from the offer' });
  assert.deepEqual(sellerStep({ ...locked(2000), revealDeadlineLedger: undefined }, terms, keyLock, 500, SAFETY), { step: 'stop', reason: 'locked escrow without reveal deadline' });
});

test('vendeur : séquestre absent (paiement échoué), payé ou remboursé → arrêt', () => {
  for (const state of ['Missing', 'Claimed', 'Refunded'] as const) {
    assert.deepEqual(sellerStep({ ...base(), state }, terms, keyLock, 500, SAFETY), { step: 'stop', reason: `escrow is ${state}` });
  }
});

test('reprise : après une révélation échouée ou retardée, on rejoue tant que la fenêtre est ouverte', () => {
  const end = 2000;
  assert.deepEqual(retryDecision({ ...base(), state: 'Claimed' }, 1500), { next: 'done' });
  assert.deepEqual(retryDecision(locked(end), end), { next: 'retry' });
  assert.deepEqual(retryDecision(locked(end), end + 1), { next: 'lost', reason: 'reveal window missed: key public, agency may refund' });
  assert.deepEqual(retryDecision({ ...base(), state: 'Refunded' }, end + 5), { next: 'lost', reason: 'escrow is Refunded' });
});
