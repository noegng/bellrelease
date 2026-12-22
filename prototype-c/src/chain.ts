// Soroban encodings for the prototype C escrow, and the claim transaction built WITHOUT RPC simulation:
// simulating `claim` would hand keySecret to the RPC operator before the seller decided to reveal it.
import {
  Address,
  Keypair,
  Operation,
  SorobanDataBuilder,
  StrKey,
  TimeoutInfinite,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  xdr,
  type Account,
  type Transaction,
} from '@stellar/stellar-sdk';
import type { ObservedDeal } from './seller.ts';

const STATES = ['Funded', 'ClaimLocked', 'Claimed', 'Refunded'] as const;

export const bytes32 = (v: bigint) => Buffer.from(v.toString(16).padStart(64, '0'), 'hex');
const toBig = (b: Buffer | Uint8Array) => BigInt('0x' + Buffer.from(b).toString('hex'));
const scAddress = (s: string) => Address.fromString(s).toScAddress();

/** `DataKey::Deal(u64)` as the contract stores it (persistent). */
export const dealKey = (dealId: bigint) => xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Deal'), nativeToScVal(dealId, { type: 'u64' })]);

export const contractDataKey = (contract: string, key: xdr.ScVal) =>
  xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: scAddress(contract), key, durability: xdr.ContractDataDurability.persistent }));
export const instanceKey = (contract: string) => contractDataKey(contract, xdr.ScVal.scvLedgerKeyContractInstance());
export const codeKey = (wasmHash: Buffer) => xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: wasmHash }));
export const accountKey = (g: string) => xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(g).xdrPublicKey() }));
/** Stellar Asset Contract balance of a contract address. */
export const sacBalanceKey = (token: string, holder: string) =>
  contractDataKey(token, xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Balance'), xdr.ScVal.scvAddress(scAddress(holder))]));

export interface ClaimTarget {
  contract: string;
  dealId: bigint;
  token: string;
  /** Classic G account paid in native XLM through the SAC. */
  seller: string;
  wasmHash: Buffer;
}

/** Every ledger entry `claim` touches. The seller checks each one exists before revealing. */
export function claimFootprint(t: ClaimTarget) {
  return {
    readOnly: [instanceKey(t.contract), codeKey(t.wasmHash), instanceKey(t.token)],
    readWrite: [contractDataKey(t.contract, dealKey(t.dealId)), sacBalanceKey(t.token, t.contract), accountKey(t.seller)],
  };
}

export interface ClaimResources {
  instructions: number;
  diskReadBytes: number;
  writeBytes: number;
  /** Upper bound in stroops; the unused refundable part is returned. */
  resourceFee: number;
}

/**
 * Generous limits: a limit that is too low would fail AFTER the key is visible. The testnet canary claim
 * simulated 3.13 M instructions, 144 disk-read bytes, 1 360 write bytes, 48 153 stroops (21 Dec. 2026);
 * the local testutils figure (1.53 M) runs the contract natively, without the Wasm VM, and underestimates.
 * The run script refuses to reveal unless these limits cover twice the canary.
 * `resourceFee` is only a floor: storage prices move, so a live sale takes today's from `claimFee` (hd/claim-fee.ts).
 */
export const CLAIM_RESOURCES: ClaimResources = { instructions: 10_000_000, diskReadBytes: 10_000, writeBytes: 10_000, resourceFee: 2_000_000 };

export interface ClaimTxInput extends ClaimTarget {
  source: Account;
  passphrase: string;
  keySecret: bigint;
  /** Last ledger at which the transaction may be included: the reveal deadline. */
  maxLedger: number;
  inclusionFee: number;
  resources: ClaimResources;
}

/** Pure: no network access, so keySecret only leaves the process when the caller submits the result. */
export function buildClaimTx(i: ClaimTxInput): Transaction {
  if (!(i.maxLedger > 0)) throw new Error('maxLedger must bound the claim to the reveal window');
  if (!StrKey.isValidEd25519PublicKey(i.seller)) throw new Error('seller must be a G account (native XLM payout)');
  const fp = claimFootprint(i);
  const data = new SorobanDataBuilder()
    .setFootprint(fp.readOnly, fp.readWrite)
    .setResources(i.resources.instructions, i.resources.diskReadBytes, i.resources.writeBytes)
    .setResourceFee(i.resources.resourceFee)
    .build();
  return new TransactionBuilder(i.source, { fee: String(i.inclusionFee), networkPassphrase: i.passphrase })
    .addOperation(
      Operation.invokeContractFunction({
        contract: i.contract,
        function: 'claim',
        args: [nativeToScVal(i.dealId, { type: 'u64' }), xdr.ScVal.scvBytes(bytes32(i.keySecret))],
      }),
    )
    .setSorobanData(data)
    .setLedgerbounds(0, i.maxLedger)
    .setTimeout(TimeoutInfinite)
    .build();
}

export type ChainDeal = ObservedDeal & { keySecret?: bigint };

/** Decodes the contract's `Deal` struct. */
export function parseDeal(v: xdr.ScVal): ChainDeal {
  const d = scValToNative(v) as Record<string, unknown>;
  const offer = d.offer as Record<string, Buffer>;
  const state = (d.state as string[])[0] as (typeof STATES)[number];
  if (!STATES.includes(state)) throw new Error(`unknown deal state ${String(state)}`);
  return {
    state,
    seller: d.seller as string,
    buyer: d.buyer as string,
    token: d.token as string,
    amount: d.amount as bigint,
    claimDeadlineLedger: d.claim_deadline as number,
    keyLock: toBig(offer.key_lock!),
    ...(d.reveal_deadline == null ? {} : { revealDeadlineLedger: d.reveal_deadline as number }),
    ...(d.key_secret == null ? {} : { keySecret: toBig(d.key_secret as Buffer) }),
  };
}
