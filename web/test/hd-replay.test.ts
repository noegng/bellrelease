import { expect, it } from 'vitest';
import { report, replayChecks, saleA, saleB } from '../src/hd-replay';
import { SCENES } from '../src/story/script';

it('replays the HD payment before expiry and the independent refund', () => {
  expect(saleA.steps.at(-1)?.hash).toBe(report.deals.A.claim.hash);
  expect(report.deals.A.claim.ledger).toBeLessThan(report.deals.A.claimDeadlineLedger);
  expect(saleB.steps.at(-1)?.hash).toBe(report.deals.B.refund.hash);
  expect(SCENES[4]?.caption).toContain('Full HD');
  expect(replayChecks(report).every(c => c.ok)).toBe(true);
  const changed = structuredClone(report);
  changed.deals.A.decryption.rgbSha256 = '00';
  expect(replayChecks(changed).some(c => !c.ok)).toBe(true);
});
