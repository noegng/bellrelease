import { Address, scValToNative } from '@stellar/stellar-sdk/base';
import receipt from '../../delivery/receipt.json';
import { hexToBytes } from '../../scripts/lib/pq-core';
import { matchesPayment } from '../../scripts/lib/delivery-payment';
import { bytesScVal, horizonTransaction, releaseTransfer, simulate } from './stellar';

const { nominalPaidDeal: paid, failedPaymentDeal: failed, cancelledDeal: cancelled } = receipt.deals;
const accounts = receipt.disposableTestnetAccounts;

async function entitled(deal: typeof receipt.deals[keyof typeof receipt.deals], buyer = deal.buyerPublicKey) {
  const result = await simulate(receipt.contract.contractId, 'is_entitled',
    bytesScVal(hexToBytes(deal.dealIdHex)), new Address(buyer).toScVal());
  if (!result.ok) throw Error('Entitlement unavailable');
  return scValToNative(result.retval);
}

export async function checkDelivery() {
  const payment = paid.transactions.payAndGrantKeyRight;
  const rejected = failed.transactions.failedPayInsufficientBalance;
  const [tx, effects, failedTx, grant, denied, other, revoked] = await Promise.all([
    horizonTransaction(payment.hash),
    releaseTransfer(payment.hash, accounts.sellerPublicKey, paid.buyerPublicKey),
    horizonTransaction(rejected.hash),
    entitled(paid), entitled(failed), entitled(paid, accounts.wrongBuyerPublicKey), entitled(cancelled),
  ]);
  const paidInFull = matchesPayment({ ...payment, amount: BigInt(paid.amountStroops) }, tx, effects);
  if (!paidInFull || grant !== true || failedTx.hash !== rejected.hash || failedTx.successful !== false
      || denied !== false || other !== false || revoked !== false) {
    throw Error('Unexpected public payment or entitlement record');
  }
  return [
    '25 test XLM paid · buyer entitled',
    'Payment failed · no key right',
    'Cancelled sale · no key right',
    'Different buyer · no key right',
  ];
}
