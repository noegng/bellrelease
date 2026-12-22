// The HD escrow (contract-hd/) seen from TypeScript: `fund_hd` arguments built only from an offer the
// agency verified, the pre-signature check of the sale binding the contract recomputes, and its deal record.
import { nativeToScVal, scValToNative, xdr, type rpc } from '@stellar/stellar-sdk';
import type { SaleTerms } from '../binding.ts';
import { bytes32, contractDataKey, dealKey, parseDeal, type ChainDeal } from '../chain.ts';
import { toArgs } from '../testnet.ts';
import type { HdCheck } from './buyer.ts';

export type VerifiedHd = Extract<HdCheck, { ok: true }>;

/** `fund_hd(buyer, deal_id, seller, token, amount, claim_deadline, offer)`, offer fields from the check only. */
export function hdFundArgs(t: SaleTerms, v: VerifiedHd): xdr.ScVal[] {
  const offer = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('key_lock'), val: xdr.ScVal.scvBytes(bytes32(v.keyLock)) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('manifest_root'), val: xdr.ScVal.scvBytes(v.manifestRoot) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('tile_count'), val: nativeToScVal(v.tileCount, { type: 'u32' }) }),
  ]);
  return [toArgs.address(t.buyer), toArgs.u64(t.dealId), toArgs.address(t.seller), toArgs.address(t.token), toArgs.i128(t.amount), toArgs.u32(t.claimDeadlineLedger), offer];
}

/**
 * Agency, on the simulated `fund_hd`: sign only if the sale binding the contract computes (network id of the
 * ledger, this contract, these terms, this manifest) is the one every verified tile proof carries.
 */
export function fundingDecision(v: VerifiedHd, simulated: Buffer | undefined): { sign: true } | { sign: false; reason: string } {
  if (!simulated) return { sign: false, reason: 'simulation returned no sale binding' };
  if (!simulated.equals(bytes32(v.saleBinding))) return { sign: false, reason: 'sale binding returned by the contract differs from the proofs' };
  return { sign: true };
}

export type HdChainDeal = ChainDeal & { saleBinding: Buffer; manifestRoot: Buffer; tileCount: number };

/** Decodes the contract's `HdDeal` (same layout as `Deal` for the fields the seller guard reads). */
export function parseHdDeal(v: xdr.ScVal): HdChainDeal {
  const d = scValToNative(v) as { sale_binding: Buffer; offer: { manifest_root: Buffer; tile_count: number } };
  return { ...parseDeal(v), saleBinding: Buffer.from(d.sale_binding), manifestRoot: Buffer.from(d.offer.manifest_root), tileCount: d.offer.tile_count };
}

/** The deal as the ledger stores it now, or undefined when that id was never funded (or is archived). */
export async function readHdDeal(server: rpc.Server, contract: string, dealId: bigint): Promise<(HdChainDeal & { ledger: number }) | undefined> {
  const res = await server.getLedgerEntries(contractDataKey(contract, dealKey(dealId)));
  const e = res.entries[0];
  return e && { ...parseHdDeal((e.val as any).contractData.val as xdr.ScVal), ledger: res.latestLedger };
}

/** A previous funding attempt can settle after the CLI has stopped polling. */
export function fundingStatus(deal: Pick<HdChainDeal, 'state' | 'saleBinding'>, expected: Buffer): string {
  if (!deal.saleBinding.equals(expected)) throw new Error('This ID belongs to a different sale. No new payment sent.');
  if (deal.state === 'Refunded') return 'Refunded. The price was returned. Do not pay again.';
  if (deal.state === 'Claimed') return 'Claimed. Seller paid. Run pnpm sale open.';
  return `${deal.state}. Payment already in escrow. Do not pay again.`;
}
