import { createHash } from 'node:crypto';
import { groth16 } from 'snarkjs';
import { BYTES_PER_FE, FR } from '../field.ts';
import { padding, type PubKey, type Zkcp } from '../zkcp.ts';
import type { HdOffer } from './offer.ts';
import { decryptTile, manifestRoot, previewCommitment, saleBinding, tileKey, type SaleCommon, type TilePublic } from './sale.ts';
import { placeTile, previewOfTile, tileCount, type HdGeometry } from './tiles.ts';

export interface HdExpect {
  buyerPk: PubKey;
  /** Network the escrow runs on (`networkId(passphrase)`). */
  networkId: Buffer;
  /** `offerBinding(terms)` of the deal the agency is about to fund. */
  offerBinding: bigint;
  geometry: HdGeometry;
  /** The whole-image preview the agency was shown (block-mean RGB). */
  preview: Uint8Array;
}

/**
 * The tile verification key, accepted only if its bytes have the digest the escrow names (`hd_vk_sha256`). A local
 * `pnpm hd:setup` rewrites the file, and proofs under another key say nothing about this sale.
 */
export function pinnedVkey(bytes: Uint8Array, expectedSha256: string): unknown {
  if (createHash('sha256').update(bytes).digest('hex') !== expectedSha256) throw new Error('verification key differs from the one the escrow names');
  return JSON.parse(Buffer.from(bytes).toString('utf8'));
}

export type HdCheck = { ok: true; keyLock: bigint; manifestRoot: Buffer; saleBinding: bigint; tileCount: number } | { ok: false; reason: string };

const sameGeometry = (a: HdGeometry, b: HdGeometry) =>
  a.width === b.width && a.height === b.height && a.tileW === b.tileW && a.tileH === b.tileH && a.logBlock === b.logBlock;

/** A field element written the one way the seller's tools write it: no sign, no leading zero, below the modulus. */
const canonical = (v: unknown): boolean => typeof v === 'string' && /^(0|[1-9]\d{0,76})$/.test(v) && BigInt(v) < FR;

/** Ciphertext elements of one tile: packed RGB, zero padding to the cipher rate, authentication tag. */
export function tileCiphertextLength(g: HdGeometry): number {
  const chunks = Math.ceil((g.tileW * g.tileH * 3) / BYTES_PER_FE);
  return chunks + padding(chunks) + 1;
}

/**
 * Agency, before funding: every tile is present once, in place, sealed to its own key under the same
 * release secret and ephemeral key, matches the preview it was shown, is bound to these deal terms and
 * this exact manifest, and carries a valid Groth16 proof. The cheap checks run before any pairing.
 */
export async function verifyHdOffer(z: Zkcp, vkey: unknown, offer: HdOffer, expect: HdExpect): Promise<HdCheck> {
  const g = expect.geometry;
  if (!sameGeometry(offer.geometry, g)) return { ok: false, reason: 'geometry differs' };
  if (offer.tiles.length !== tileCount(g)) return { ok: false, reason: 'tile count differs' };
  if (expect.preview.length !== (g.width >> g.logBlock) * (g.height >> g.logBlock) * 3) return { ok: false, reason: 'preview size differs' };
  if (offer.buyerPk.length !== 2) return { ok: false, reason: 'invalid buyer public key: expected 2 coordinates' };
  if (offer.ephPk.length !== 2) return { ok: false, reason: 'invalid ephemeral public key: expected 2 coordinates' };
  // Parse only decimal strings; the range of each key is checked after the more specific key checks below.
  if (![offer.keyLock, ...offer.buyerPk, ...offer.ephPk].every((v) => typeof v === 'string' && /^(0|[1-9]\d{0,76})$/.test(v))) return { ok: false, reason: 'keys are not canonical field elements' };
  const common: SaleCommon = {
    geometry: g,
    keyLock: BigInt(offer.keyLock),
    buyerPk: [BigInt(offer.buyerPk[0]!), BigInt(offer.buyerPk[1]!)],
    ephPk: [BigInt(offer.ephPk[0]!), BigInt(offer.ephPk[1]!)],
  };
  if (common.buyerPk[0] !== expect.buyerPk[0] || common.buyerPk[1] !== expect.buyerPk[1]) return { ok: false, reason: 'sealed for another recipient' };
  const buyerErr = z.validatePubKey(common.buyerPk);
  if (buyerErr) return { ok: false, reason: `invalid buyer public key: ${buyerErr}` };
  const ephErr = z.validatePubKey(common.ephPk);
  if (ephErr) return { ok: false, reason: `invalid ephemeral public key: ${ephErr}` };
  if (![offer.keyLock, ...offer.buyerPk, ...offer.ephPk].every(canonical)) return { ok: false, reason: 'keys are not canonical field elements' };

  const publics: TilePublic[] = [];
  const bindings: bigint[] = [];
  const ciphertextLength = tileCiphertextLength(g);
  for (const [i, tile] of offer.tiles.entries()) {
    const fail = (reason: string): HdCheck => ({ ok: false, reason: `tile ${i}: ${reason}` });
    if (tile.publicSignals.length !== 10) return fail('wrong number of public signals');
    // The commitment pads short blocks with zeros and hashes modulo r, but decryption does neither: a paid
    // offer that passed the hash alone could still be impossible to open.
    if (tile.ciphertext.length !== ciphertextLength) return fail('wrong ciphertext length');
    if (![...tile.publicSignals, ...tile.ciphertext].every(canonical)) return fail('non-canonical field element');
    const s = tile.publicSignals.map(BigInt);
    const [index, orig, preview, ct, keyLock, bx, by, ex, ey, binding] = s as [bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint];
    if (index !== BigInt(i)) return fail('out of place');
    if (keyLock !== common.keyLock) return fail('other release secret');
    if (bx !== common.buyerPk[0] || by !== common.buyerPk[1]) return fail('sealed for another recipient');
    if (ex !== common.ephPk[0] || ey !== common.ephPk[1]) return fail('other ephemeral key');
    if (z.hasher.ciphertextCommitment(tile.ciphertext.map(BigInt)) !== ct) return fail('ciphertext does not match its commitment');
    if (previewCommitment(z, previewOfTile(expect.preview, g, i)) !== preview) return fail('preview differs from the one shown');
    publics.push({ tileIndex: i, origCommitment: orig, previewCommitment: preview, ctCommitment: ct });
    bindings.push(binding);
  }

  const root = manifestRoot(common, publics);
  const expected = saleBinding(expect.networkId, expect.offerBinding, root);
  const wrong = bindings.findIndex((b) => b !== expected);
  if (wrong >= 0) return { ok: false, reason: `tile ${wrong}: sale binding differs` };

  for (const [i, tile] of offer.tiles.entries()) {
    if (!(await groth16.verify(vkey, tile.publicSignals, tile.proof))) return { ok: false, reason: `tile ${i}: invalid Groth16 proof` };
  }
  return { ok: true, keyLock: common.keyLock, manifestRoot: root, saleBinding: expected, tileCount: offer.tiles.length };
}

/** Agency, after `claim` made keySecret public: decrypts and reassembles the exact RGB bytes. */
export function openHdOffer(z: Zkcp, offer: HdOffer, keySecret: bigint, buyerSk: bigint): Uint8Array {
  const g = offer.geometry;
  const shared = z.ecdh(buyerSk, [BigInt(offer.ephPk[0]!), BigInt(offer.ephPk[1]!)]);
  const rgb = new Uint8Array(g.width * g.height * 3);
  offer.tiles.forEach((tile, i) => {
    placeTile(rgb, g, i, decryptTile(tileKey(z, shared, keySecret, i), tile.ciphertext.map(BigInt), g.tileW * g.tileH * 3));
  });
  return rgb;
}
