// The proof view replays prototype C's recorded testnet run: sale A paid, sale B refunded, kept apart.
import { describe, expect, it } from 'vitest';
import report from '../../prototype-c/deployments/testnet.json';
import { liveVerdict, replayChecks, saleA, saleB, type Report } from '../src/replay';

describe('testnet replay of prototype C', () => {
  it('lists sale A in ledger order, each step with its explorer link', () => {
    expect(saleA.steps.map((s) => s.key)).toEqual(['fund', 'lock', 'refundRefused', 'claim']);
    const ledgers = saleA.steps.map((s) => s.ledger);
    expect([...ledgers].sort((a, b) => a - b)).toEqual(ledgers);
    for (const s of saleA.steps.filter((s) => s.hash)) expect(s.href).toBe(`https://stellar.expert/explorer/testnet/tx/${s.hash}`);
    expect(saleA.steps.find((s) => s.key === 'refundRefused')!.hash).toBeUndefined();
    expect(saleA.amountXlm).toBe('25');
  });

  it('keeps sale B separate: refunded, its key never disclosed', () => {
    expect(saleB.steps.map((s) => s.key)).toEqual(['fund', 'wrongKey', 'refund']);
    expect(saleB.steps.find((s) => s.key === 'wrongKey')!.status).toBe('FAILED');
    expect(saleB.keyDisclosures).toBe(0);
  });

  it('passes every recorded check', () => {
    const checks = replayChecks(report as Report);
    expect(checks.length).toBeGreaterThanOrEqual(6);
    for (const c of checks) expect(c.ok, c.name).toBe(true);
  });

  it('flags a payment recorded before the original deadline', () => {
    const bad = structuredClone(report) as Report;
    bad.deals.A.claimAttempts[0]!.ledger = bad.deals.A.claimDeadlineLedger - 1;
    const failed = replayChecks(bad).filter((c) => !c.ok).map((c) => c.name);
    expect(failed.join(' ')).toMatch(/after the original deadline/);
  });

  it('flags a decrypted file that differs from the original', () => {
    const bad = structuredClone(report) as Report;
    bad.deals.A.decryption.rebuiltPngSha256 = '00';
    expect(replayChecks(bad).some((c) => !c.ok && /identical/.test(c.name))).toBe(true);
  });

  it('compares a live read with the recorded step', () => {
    const fund = saleA.steps[0]!;
    expect(liveVerdict(fund, { successful: true, ledger: fund.ledger })).toBe('match');
    expect(liveVerdict(fund, { successful: false, ledger: fund.ledger })).toBe('mismatch');
    expect(liveVerdict(fund, { successful: true, ledger: fund.ledger + 1 })).toBe('mismatch');
    const wrongKey = saleB.steps[1]!;
    expect(liveVerdict(wrongKey, { successful: false, ledger: wrongKey.ledger })).toBe('match');
  });
});
