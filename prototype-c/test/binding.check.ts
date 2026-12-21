import { test } from 'node:test';
import assert from 'node:assert/strict';
import { offerBinding, loadScenario, type DealTerms } from '../src/binding.ts';

const terms: DealTerms = loadScenario();

test('liaison d’offre : < 2^248, déterministe, vecteur partagé avec le contrat Rust', () => {
  const b = offerBinding(terms);
  assert.ok(b < 1n << 248n);
  assert.equal(b, offerBinding({ ...terms }));
  assert.equal(b.toString(16), 'af43f611de62c8394f3b4d485c59dbda9a5e3a6013cba5f744c8b5de067a7f');
});

test('liaison d’offre : chaque terme du contrat la change', () => {
  const b = offerBinding(terms);
  const variants: Partial<DealTerms>[] = [
    { contract: 'CD6JN3R7ITOYOBM6QRFD3ZWNS4G4H564GUYMJSODBXQYT3TM6UVR5ZMZ' },
    { dealId: 2n },
    { seller: terms.thirdParty },
    { buyer: terms.thirdParty },
    { token: terms.contract },
    { amount: terms.amount + 1n },
    { claimDeadlineLedger: terms.claimDeadlineLedger + 1 },
  ];
  for (const v of variants) assert.notEqual(offerBinding({ ...terms, ...v }), b, JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? String(x) : x)));
});
