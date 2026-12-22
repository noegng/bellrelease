import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FIXTURES_DIR } from './paths.ts';

export const BINDING_DOMAIN = 'bellrelease-c:offer:v1';

/** The terms every proof of a sale is bound to. */
export interface SaleTerms {
  contract: string;
  dealId: bigint;
  seller: string;
  buyer: string;
  token: string;
  amount: bigint;
  claimDeadlineLedger: number;
}

export interface DealTerms extends SaleTerms {
  thirdParty: string;
}

export function loadScenario(): DealTerms & { fundLedger: number; tokenAdmin: string } {
  const s = JSON.parse(readFileSync(join(FIXTURES_DIR, 'scenario.json'), 'utf8'));
  return { ...s, dealId: BigInt(s.dealId), amount: BigInt(s.amount) };
}

function strkey(s: string): Buffer {
  if (!/^[GC][A-Z2-7]{55}$/.test(s)) throw new Error(`not a G/C strkey: ${s}`);
  return Buffer.from(s, 'ascii');
}

/**
 * SHA-256 over the deal terms, first byte cleared so the value is a canonical BN254 scalar.
 * Recomputed by the contract in `fund`: a proof made for one deal cannot fund another.
 */
export function offerBinding(t: SaleTerms): bigint {
  const u64 = Buffer.alloc(8);
  u64.writeBigUInt64BE(t.dealId);
  const i128 = Buffer.from(BigInt.asUintN(128, t.amount).toString(16).padStart(32, '0'), 'hex');
  const u32 = Buffer.alloc(4);
  u32.writeUInt32BE(t.claimDeadlineLedger);
  const digest = createHash('sha256')
    .update(Buffer.concat([Buffer.from(BINDING_DOMAIN), strkey(t.contract), u64, strkey(t.seller), strkey(t.buyer), strkey(t.token), i128, u32]))
    .digest();
  digest[0] = 0;
  return BigInt('0x' + digest.toString('hex'));
}
