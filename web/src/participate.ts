// Words for the reader's own final check on #proof: what to press, and what a live Horizon read means
// next to the recorded replay. Pure, so the copy is tested; proof.ts wires it to the page.
import { saleA, saleB } from './hd-replay';

export type LiveRead = 'match' | 'mismatch' | 'unread';
export type Summary = { tone: 'pass' | 'fail' | 'idle'; text: string };

export const VERIFY_A_LABEL = `Verify the ${saleA.amountXlm} test XLM payment`;
export const COMPARE_B_LABEL = 'Compare with Sale B’s refund';

const fmt = (n: number): string => n.toLocaleString('en-US');
const ledgerOf = (steps: typeof saleA.steps | typeof saleB.steps, key: string) => fmt(steps.find((s) => s.key === key)!.ledger);

const CONFIRMED = {
  A: () => `Confirmed live on Horizon: ${saleA.amountXlm} test XLM paid to Amara at ledger ${ledgerOf(saleA.steps, 'claim')}.`,
  B: () =>
    `Confirmed live on Horizon: Sale B’s ${saleB.amountXlm} test XLM refunded to the agency at ledger ${ledgerOf(saleB.steps, 'refund')}. Recorded run: key never published.`,
};

export function liveSummary(sale: 'A' | 'B', reads: readonly LiveRead[]): Summary {
  const count = (r: LiveRead) => reads.filter((x) => x === r).length;
  if (count('mismatch') > 0) {
    return { tone: 'fail', text: `Live read differs from the recorded replay for ${count('mismatch')} of ${reads.length} transactions. Open the links to compare.` };
  }
  if (count('unread') > 0) {
    return { tone: 'idle', text: `Horizon unreachable for ${count('unread')} of ${reads.length} transactions; the recorded replay is unchanged. Try again.` };
  }
  return { tone: 'pass', text: CONFIRMED[sale]() };
}

export const paymentText = (): string =>
  `Payment: Amara’s claim moved ${saleA.amountXlm} test XLM from the contract to her account and published the release key in the same transaction.`;

export const decryptionText = (): string => {
  const d = saleA.decryption;
  return `Decryption: the agency’s side then decrypted ${fmt(d.bytes)} RGB bytes locally, with that key and its private key, and matched the original RGB checksum (${d.rgbSha256.slice(0, 8)}…). Another agency key fails. Nothing is decrypted on Stellar, and this page decrypts nothing: the agency’s private key is never published. In this recorded run one script played both sides. In a real sale this happens on the agency’s own computer.`;
};
