// The final check is the reader's: a clear call to verify Sale A's payment live, then compare Sale B's
// refund, with the recorded replay kept apart from what Horizon says now.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { COMPARE_B_LABEL, decryptionText, liveSummary, paymentText, VERIFY_A_LABEL } from '../src/participate';
import { saleA, saleB } from '../src/hd-replay';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const textOf = (fragment: string) => fragment.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const element = (id: string) => {
  const match = new RegExp(`<([a-z]+)[^>]*id="${id}"[^>]*>([\\s\\S]*?)</\\1>`).exec(html);
  if (!match) throw new Error(`#${id} missing`);
  return { tag: match[0], text: textOf(match[2]!) };
};
const claimLedger = saleA.steps.find((s) => s.key === 'claim')!.ledger;
const refundLedger = saleB.steps.find((s) => s.key === 'refund')!.ledger;

describe('call to verify', () => {
  it('names the 25 test XLM payment, in the comic ending and on #proof', () => {
    expect(VERIFY_A_LABEL).toBe(`Verify the ${saleA.amountXlm} test XLM payment`);
    expect(saleA.amountXlm).toBe('25');
    const cta = element('ending-verify');
    expect(cta.text).toBe(`${VERIFY_A_LABEL} →`);
    expect(cta.tag).toContain('href="#proof"');
    expect(element('c-verify-a').text).toBe(VERIFY_A_LABEL);
    expect(element('c-verify-b').text).toBe(COMPARE_B_LABEL);
  });

  it('waits for the reader instead of checking on its own', () => {
    expect(element('c-verify-a-note').text).toMatch(/not checked yet/i);
    expect(element('c-verify-b').tag).toContain('disabled');
  });

  it('labels recorded replay and live reads apart', () => {
    const legend = element('c-legend').text;
    expect(legend).toMatch(/recorded/i);
    expect(legend).toMatch(/replay/i);
    expect(legend).toMatch(/live/i);
    expect(legend).toMatch(/Horizon/);
  });
});

describe('live summaries', () => {
  it('confirms Sale A: 25 test XLM paid to Amara at the claim ledger', () => {
    const s = liveSummary('A', ['match', 'match', 'match']);
    expect(s.tone).toBe('pass');
    expect(s.text).toContain(`${saleA.amountXlm} test XLM`);
    expect(s.text).toContain('Amara');
    expect(s.text).toContain(claimLedger.toLocaleString('en-US'));
    expect(s.text).toMatch(/live on Horizon/i);
  });

  it('confirms Sale B: the agency got its test XLM back and the key stayed private', () => {
    const s = liveSummary('B', ['match', 'match', 'match']);
    expect(s.tone).toBe('pass');
    expect(s.text).toContain(`${saleB.amountXlm} test XLM`);
    expect(s.text).toMatch(/refunded to the agency/i);
    expect(s.text).toContain(refundLedger.toLocaleString('en-US'));
    expect(s.text).toMatch(/key never published/i);
  });

  it('reports a live difference without hiding the recorded replay', () => {
    const s = liveSummary('A', ['match', 'mismatch', 'match']);
    expect(s.tone).toBe('fail');
    expect(s.text).toMatch(/differs/i);
    expect(s.text).toMatch(/recorded replay/i);
  });

  it('says when Horizon cannot be read, and that the replay is unchanged', () => {
    const s = liveSummary('B', ['unread', 'match', 'match']);
    expect(s.tone).toBe('idle');
    expect(s.text).toMatch(/Horizon unreachable/i);
    expect(s.text).toMatch(/recorded replay is unchanged/i);
  });
});

describe('payment and decryption', () => {
  it('pays Amara and publishes the key in the same transaction', () => {
    const t = paymentText();
    expect(t).toContain(`${saleA.amountXlm} test XLM`);
    expect(t).toMatch(/same transaction/i);
    expect(t).toMatch(/Amara/);
  });

  it('decrypts on the agency’s own computer, not on Stellar or in this page', () => {
    const t = decryptionText();
    expect(t).toMatch(/agency’s own computer/i);
    expect(t).toMatch(/private key/i);
    expect(t).toMatch(/this page decrypts nothing/i);
    expect(t).toMatch(/another agency key fails/i);
  });
});

it('links the paid, refunded and refused outcomes to their distinct recorded sales before the tile check', () => {
  const summary = html.slice(html.indexOf('class="proof-summary"'), html.indexOf('id="proof-tile-demo"'));
  const pause = JSON.parse(readFileSync(new URL('../../prototype-c/deployments/refund-pause.json', import.meta.url), 'utf8'));
  const receipts = [saleA.steps.find(s => s.key === 'claim')!.hash, saleB.steps.find(s => s.key === 'refund')!.hash,
    pause.transactions.refusedRefund.hash, pause.transactions.claim.hash];
  for (const hash of receipts) expect(summary).toContain('/tx/' + hash + '"');
  expect(textOf(summary)).toMatch(/refund.*paused/i);
});
