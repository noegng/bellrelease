// The ending's last move: ask for the money back before and after the deadline. Both answers replay
// the recorded testnet run (sale A's refused simulation, sale B's refund transaction).
import { saleA, saleB, type ReplayStep } from '../hd-replay';

export type RefundMoment = 'before' | 'after';

const recorded = (steps: readonly ReplayStep[], key: string): ReplayStep => steps.find((s) => s.key === key)!;

export const REFUND_ANSWERS = {
  before: {
    verdict: 'Refused.',
    text: 'Amara still has time to collect, so the fee stays locked.',
    step: recorded(saleA.steps, 'refundRefused'),
  },
  after: {
    verdict: 'Refunded.',
    text: `In a separate sale, the seller never collected. The agency got its ${saleB.amountXlm} test XLM back.`,
    step: recorded(saleB.steps, 'refund'),
  },
} as const;

/** Wires the two refund buttons. The returned function clears the answer when the story is replayed. */
export function mountRefund(root: HTMLElement): () => void {
  const result = root.querySelector<HTMLElement>('[data-refund-result]')!;
  const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-refund]'));

  function show(moment: RefundMoment | null): void {
    for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.refund === moment));
    result.hidden = moment === null;
    if (!moment) return;
    const { verdict, text, step } = REFUND_ANSWERS[moment];
    const strong = document.createElement('strong');
    strong.textContent = verdict;
    result.dataset.state = moment;
    result.replaceChildren(strong, ` ${text}`);
    if (!step.hash) return;
    const link = document.createElement('a');
    link.href = step.href;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = 'See the transaction ↗';
    result.append(' ', link);
  }

  for (const b of buttons) b.addEventListener('click', () => show(b.dataset.refund as RefundMoment));
  return () => show(null);
}
