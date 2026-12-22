// What the seller must offer in fees before publishing the key. Storage prices on the network can rise a hundredfold
// within hours, and a claim that offers too little fails after its key is visible.
import { randomBytes } from 'node:crypto';
import { CLAIM_RESOURCES } from '../chain.ts';
import { NATIVE_SAC, toArgs, xlmBalance, type RecordingRpc } from '../testnet.ts';
import { hdFundArgs } from './escrow.ts';

const INCLUSION_FEE = 10_000;
/** Kept aside for the account's minimum balance, in stroops. */
const RESERVE = 20_000_000n;
/** Half the longest window a buyer accepts, so the probe always has a valid deadline. */
const PROBE_WINDOW = 360;

/** Pure: the fee to offer given today's price for a whole new sale, or why the seller cannot afford to claim. */
export function chooseClaimFee(newSaleFee: number, balance: bigint): { ok: true; resourceFee: number } | { ok: false; reason: string } {
  const resourceFee = Math.max(CLAIM_RESOURCES.resourceFee, newSaleFee);
  const needed = BigInt(resourceFee + INCLUSION_FEE) + RESERVE;
  return balance >= needed ? { ok: true, resourceFee } : { ok: false, reason: `the seller account needs ${needed} stroops to cover today's network fees, it has ${balance}` };
}

/**
 * Simulating `claim` would show the key to the RPC. A new sale stores two whole entries where a claim adds 32 bytes to
 * one, so its simulated fee, which carries no secret, is a safe ceiling. The unused part is returned by the network.
 */
export async function claimFee(net: RecordingRpc, contract: string, seller: string, otherAccount: string): Promise<ReturnType<typeof chooseClaimFee>> {
  const random = () => Buffer.concat([Buffer.alloc(1), randomBytes(31)]);
  const args = hdFundArgs(
    { contract, dealId: randomBytes(8).readBigUInt64BE(), seller: otherAccount, buyer: seller, token: NATIVE_SAC, amount: 1n, claimDeadlineLedger: (await net.latestLedger()) + PROBE_WINDOW },
    { ok: true, keyLock: BigInt(`0x${random().toString('hex')}`), manifestRoot: random(), saleBinding: 0n, tileCount: 1 },
  );
  const { rec } = await net.simulate(await net.build(seller, net.call(contract, 'fund_hd', ...args)), 'price of storage today');
  if (!rec.ok || !rec.minResourceFee) return { ok: false, reason: `today's network fees are unknown: ${rec.error}` };
  return chooseClaimFee(Number(rec.minResourceFee), await xlmBalance(net.server, seller));
}
