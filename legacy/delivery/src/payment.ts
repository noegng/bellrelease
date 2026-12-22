// Display-only comparison of public Horizon records. Never authorize a key release here.
export function matchesPayment(
  expected: { hash: string; ledger: number; amount: bigint },
  tx: { hash: string; ledger: number; successful: boolean },
  transfer: { payerDebited: bigint; sellerCredited: bigint },
): boolean {
  return tx.successful === true && tx.hash === expected.hash && tx.ledger === expected.ledger
    && expected.amount > 0n && transfer.payerDebited === expected.amount
    && transfer.sellerCredited === expected.amount;
}
