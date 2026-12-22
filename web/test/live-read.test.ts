// "Confirmed live" must mean the contract call and the payment, not only a successful transaction.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { report, saleA, saleB, type RecordedStep } from '../src/hd-replay';
import { readLive } from '../src/stellar';

const claim = saleA.steps.find((s) => s.key === 'claim') as RecordedStep;
const { amara, agency } = report.accounts;
// As Horizon returned it on 22 December 2026 for sale A's claim.
const operation = {
  type: 'invoke_host_function',
  parameters: [
    { type: 'Address', value: 'AAAAEgAAAAGT3tXICtPZBaZpW2rKY9oxdtGyXGXILmItukf9tQwsVA==' },
    { type: 'Sym', value: 'AAAADwAAAAVjbGFpbQAAAA==' },
    { type: 'U64', value: 'AAAABQAAAAAAAAAB' },
    { type: 'Bytes', value: 'AAAADQAAACAIq8ok21JQRvR3Q+gOdYavRvYgrdNyZUJWmas81vjwUQ==' },
  ],
  asset_balance_changes: [{ asset_type: 'native', type: 'transfer', from: report.contract.id, to: amara, amount: '25.0000000' }],
};

function horizon(operations: object[], tx = { successful: true, ledger: claim.ledger }): void {
  vi.stubGlobal('fetch', async (url: string) => Response.json(url.endsWith('/operations') ? { _embedded: { records: operations } } : tx));
}
afterEach(() => vi.unstubAllGlobals());

describe('live read of a recorded transaction', () => {
  it('confirms the claim only when the contract paid Amara the recorded price', async () => {
    horizon([operation]);
    expect(await readLive(claim)).toBe('match');
    for (const change of [{ to: agency }, { amount: '24.0000000' }, { asset_type: 'credit_alphanum4' }]) {
      horizon([{ ...operation, asset_balance_changes: [{ ...operation.asset_balance_changes[0], ...change }] }]);
      expect(await readLive(claim), JSON.stringify(change)).toBe('mismatch');
    }
    horizon([{ ...operation, asset_balance_changes: null }]);
    expect(await readLive(claim)).toBe('mismatch');
  });

  it('refuses another status, ledger or call', async () => {
    horizon([operation], { successful: false, ledger: claim.ledger });
    expect(await readLive(claim)).toBe('mismatch');
    horizon([operation], { successful: true, ledger: claim.ledger + 1 });
    expect(await readLive(claim)).toBe('mismatch');
    horizon([operation]);
    expect(await readLive(saleB.steps.find((s) => s.key === 'refund') as RecordedStep)).toBe('mismatch');
  });
});
