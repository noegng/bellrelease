// The one file a seller sends a buyer in `scripts/sale.ts`: sale terms, preview and encrypted offer, no secret.
// It comes from the other party, so every field is checked before it reaches the verifier or the wallet.
import { encodePng } from '../../../scripts/lib/png.ts';
import type { SaleTerms } from '../binding.ts';
import { decodePngRgb } from '../png.ts';
import { REVEAL_WINDOW } from '../seller.ts';
import type { HdOffer } from './offer.ts';
import { HD_1080P, checkGeometry, type HdGeometry } from './tiles.ts';

export interface SalePackage {
  terms: SaleTerms;
  previewPng: Buffer;
  offer: HdOffer;
}

/** What the buyer decided on its own, before opening the seller's file. */
export interface BuyerRules {
  contract: string;
  token: string;
  buyer: string;
  maxAmount: bigint;
}

/** Ledgers the contract requires before the deadline (120), plus room to review the preview and sign. */
const MIN_LEDGERS_LEFT = 150;

export function serializePackage({ terms, previewPng, offer }: SalePackage): string {
  return JSON.stringify({
    terms: { ...terms, dealId: terms.dealId.toString(), amount: terms.amount.toString() },
    previewPng: previewPng.toString('base64'),
    offer,
  });
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

function parseGeometry(v: unknown): HdGeometry {
  if (!isRecord(v)) throw new Error('offer without geometry');
  const { width, height } = v;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || (width as number) <= 0 || (height as number) <= 0) throw new Error('invalid photo size');
  // Tile size and preview scale are those of the proven circuit, never the seller's choice.
  const g: HdGeometry = { ...HD_1080P, width: width as number, height: height as number };
  checkGeometry(g);
  if (g.width * g.height > HD_1080P.width * HD_1080P.height) throw new Error('photo larger than 1920×1080');
  return g;
}

export function parsePackage(text: string): SalePackage {
  const p: unknown = JSON.parse(text);
  if (!isRecord(p) || !isRecord(p.terms) || !isRecord(p.offer) || typeof p.previewPng !== 'string') throw new Error('not a BellRelease sale file');
  const { terms: t, offer: o } = p;
  const text56 = (k: string) => {
    if (typeof t[k] !== 'string' || !/^[GC][A-Z2-7]{55}$/.test(t[k])) throw new Error(`invalid ${k} address`);
    return t[k];
  };
  const integer = (k: string) => {
    if (typeof t[k] !== 'string' || !/^\d{1,20}$/.test(t[k])) throw new Error(`invalid ${k}`);
    return BigInt(t[k]);
  };
  if (!Number.isSafeInteger(t.claimDeadlineLedger)) throw new Error('invalid claimDeadlineLedger');
  if (typeof o.keyLock !== 'string' || !isStrings(o.buyerPk) || !isStrings(o.ephPk) || typeof o.manifestRoot !== 'string') throw new Error('invalid offer keys');
  if (!Array.isArray(o.tiles) || !o.tiles.every((x) => isRecord(x) && isStrings(x.ciphertext) && isStrings(x.publicSignals) && isRecord(x.proof))) throw new Error('invalid offer tiles');
  return {
    terms: {
      contract: text56('contract'),
      dealId: integer('dealId'),
      seller: text56('seller'),
      buyer: text56('buyer'),
      token: text56('token'),
      amount: integer('amount'),
      claimDeadlineLedger: t.claimDeadlineLedger as number,
    },
    previewPng: Buffer.from(p.previewPng, 'base64'),
    offer: { ...(o as unknown as HdOffer), geometry: parseGeometry(o.geometry) },
  };
}

/** The preview the buyer looks at, refused unless its size is the one the photo's geometry implies. */
export function previewRgb({ previewPng, offer: { geometry: g } }: SalePackage): Uint8Array {
  return decodePngRgb(previewPng, (width, height) => {
    if (width !== g.width >> g.logBlock || height !== g.height >> g.logBlock) throw new Error('preview size does not match the photo');
  }).rgb;
}

/**
 * The preview as an image file, redrawn from the pixels the proofs cover. The seller's own file could carry more than
 * those pixels, such as an animation that shows another picture.
 */
export function provenPreviewPng(sale: SalePackage): Uint8Array {
  const { width, height, logBlock } = sale.offer.geometry;
  return encodePng(width >> logBlock, height >> logBlock, previewRgb(sale));
}

/** Why the buyer should not pay these terms, or undefined. The proofs are checked separately. */
export function findTermsProblem(t: SaleTerms, rules: BuyerRules, currentLedger: number): string | undefined {
  if (t.contract !== rules.contract) return 'another escrow contract';
  if (t.token !== rules.token) return 'another token than native XLM';
  if (t.buyer !== rules.buyer) return 'made for another buyer';
  if (t.seller === rules.buyer) return 'seller and buyer are the same account';
  if (t.amount <= 0n || t.amount > rules.maxAmount) return 'price above your limit';
  if (t.claimDeadlineLedger < currentLedger + MIN_LEDGERS_LEFT) return 'too close to the deadline: ask for a new offer';
  if (t.claimDeadlineLedger > currentLedger + REVEAL_WINDOW) return `deadline more than ${REVEAL_WINDOW} ledgers away`;
  return undefined;
}
