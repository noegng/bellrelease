// What a Horizon operation really did: contract, function, deal and payment, decoded without the Stellar SDK
// so the web page and `pnpm verify` read a receipt the same way.

export interface HorizonOperation {
  type: string;
  parameters?: { type: string; value: string }[] | null;
  asset_balance_changes?: { asset_type: string; type: string; from?: string; to?: string; amount: string }[] | null;
}

export interface ExpectedCall {
  contract: string;
  fn: 'fund_hd' | 'lock_claim' | 'claim' | 'refund';
  /** Decimal string for ids beyond 2^53. */
  dealId: number | string;
  /** Native XLM moved by the call; undefined when it must move nothing. */
  transfer?: { from: string; to: string; stroops: string };
}

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const xdrHex = (base64: string) => hex(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
const u32 = (n: number) => n.toString(16).padStart(8, '0');

/** The 32-byte id inside a `C…` address (RFC 4648 base32: version byte, id, checksum). */
function contractIdHex(address: string): string {
  let bits = '';
  for (const c of address) bits += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0');
  return hex(Uint8Array.from({ length: 32 }, (_, i) => parseInt(bits.slice(8 + 8 * i, 16 + 8 * i), 2)));
}

/** `ScVal` encodings of the three arguments a receipt must carry. */
const addressArg = (contract: string) => `${u32(18)}${u32(1)}${contractIdHex(contract)}`;
const u64Arg = (n: number | string) => `${u32(5)}${BigInt(n).toString(16).padStart(16, '0')}`;
const symbolArg = (name: string) => {
  const bytes = hex(new TextEncoder().encode(name));
  return `${u32(15)}${u32(name.length)}${bytes.padEnd(Math.ceil(name.length / 4) * 8, '0')}`;
};

const toStroops = (amount: string) => {
  const [whole, fraction = ''] = amount.split('.');
  return BigInt(whole! + fraction.padEnd(7, '0')).toString();
};

/** Why these operations are not the expected call, or undefined when they are. */
export function findReceiptProblem(operations: readonly HorizonOperation[], expected: ExpectedCall): string | undefined {
  const [op] = operations;
  if (operations.length !== 1 || op?.type !== 'invoke_host_function' || !op.parameters) return 'not a single contract call';
  const args = op.parameters.map((p) => xdrHex(p.value));
  if (args[0] !== addressArg(expected.contract)) return 'another contract';
  if (args[1] !== symbolArg(expected.fn)) return `not a ${expected.fn} call`;
  // `fund_hd(buyer, deal_id, …)` names the buyer first; the other calls start with the deal.
  if (args[expected.fn === 'fund_hd' ? 3 : 2] !== u64Arg(expected.dealId)) return 'another deal';

  const moves = op.asset_balance_changes ?? [];
  const want = expected.transfer;
  if (!want) return moves.length === 0 ? undefined : 'unexpected payment';
  const [move] = moves;
  const same =
    moves.length === 1 && move!.type === 'transfer' && move!.asset_type === 'native' && move!.from === want.from && move!.to === want.to && toStroops(move!.amount) === want.stroops;
  return same ? undefined : 'payment differs';
}
