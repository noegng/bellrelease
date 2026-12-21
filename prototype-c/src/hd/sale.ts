import { createHash } from 'node:crypto';
import { poseidonDecrypt, poseidonEncrypt } from '@zk-kit/poseidon-cipher';
import { packBytes, unpackBytes } from '../field.ts';
import { CIPHER_NONCE, padding, type KeyPair, type PubKey, type Zkcp } from '../zkcp.ts';
import { blockMean, checkGeometry, cropTile, tileCount, type HdGeometry } from './tiles.ts';

export const HD_PREVIEW_DOMAIN = 1005n;
export const MANIFEST_DOMAIN = 'bellrelease-c:hd-manifest:v1';
export const SALE_DOMAIN = 'bellrelease-c:hd-sale:v2';

export interface HdSecrets {
  /** Released on chain by `claim`: one value opens every tile, only together with the agency's key. */
  keySecret: bigint;
  /** Ephemeral ECDH key pair shared by all tiles; the secret half is never released. */
  eph: KeyPair;
}

/** Same values in every tile proof of one sale. */
export interface SaleCommon {
  geometry: HdGeometry;
  keyLock: bigint;
  buyerPk: PubKey;
  ephPk: PubKey;
}

export interface HdSealed extends SaleCommon {
  ciphertexts: bigint[][];
  secrets: HdSecrets;
}

export interface TilePublic {
  tileIndex: number;
  origCommitment: bigint;
  previewCommitment: bigint;
  ctCommitment: bigint;
}

/** K_i = Poseidon(ECDH.x, ECDH.y, keySecret, i): mirrors `ZkcpTile`, distinct key per tile. */
export function tileKey(z: Zkcp, shared: PubKey, keySecret: bigint, index: number): [bigint, bigint] {
  return [z.hasher.poseidon([shared[0], shared[1], keySecret, BigInt(index)]), 0n];
}

export function encryptTile(key: [bigint, bigint], tile: Uint8Array): bigint[] {
  const chunks = packBytes(tile);
  return poseidonEncrypt([...chunks, ...Array<bigint>(padding(chunks.length)).fill(0n)], key, CIPHER_NONCE);
}

/** Authenticated decryption (throws on a wrong key or a modified ciphertext), then exact byte unpacking. */
export function decryptTile(key: [bigint, bigint], ciphertext: readonly bigint[], byteLength: number): Uint8Array {
  const plain = poseidonDecrypt([...ciphertext], key, CIPHER_NONCE, ciphertext.length - 1);
  const pad = padding(Math.ceil(byteLength / 31));
  if (plain.slice(plain.length - pad).some((x) => x !== 0n)) throw new Error('non-zero padding');
  return unpackBytes(plain.slice(0, plain.length - pad), byteLength);
}

export const newHdSecrets = (z: Zkcp): HdSecrets => ({ keySecret: z.randomFieldElement(), eph: z.newKeyPair() });

/** Seller: encrypts every tile to the agency under one release secret. */
export function sealHd(z: Zkcp, rgb: Uint8Array, geometry: HdGeometry, buyerPk: PubKey, secrets = newHdSecrets(z)): HdSealed {
  checkGeometry(geometry);
  if (rgb.length !== geometry.width * geometry.height * 3) throw new Error('image size does not match the geometry');
  const ephErr = z.validatePubKey(secrets.eph.pk);
  if (ephErr) throw new Error(`invalid ephemeral public key: ${ephErr}`);
  const shared = z.ecdh(secrets.eph.sk, buyerPk);
  const ciphertexts = Array.from({ length: tileCount(geometry) }, (_, i) =>
    encryptTile(tileKey(z, shared, secrets.keySecret, i), cropTile(rgb, geometry, i)),
  );
  return { geometry, keyLock: z.keyLock(secrets.keySecret), buyerPk, ephPk: secrets.eph.pk, ciphertexts, secrets };
}

export const previewCommitment = (z: Zkcp, preview: Uint8Array) => z.hasher.chain(packBytes(preview), HD_PREVIEW_DOMAIN);

export function tilePublic(z: Zkcp, rgb: Uint8Array, sealed: HdSealed, index: number): TilePublic {
  const g = sealed.geometry;
  const tile = cropTile(rgb, g, index);
  return {
    tileIndex: index,
    origCommitment: z.hasher.origCommitment(tile),
    previewCommitment: previewCommitment(z, blockMean(tile, g.tileW, g.tileH, g.logBlock)),
    ctCommitment: z.hasher.ciphertextCommitment(sealed.ciphertexts[index]!),
  };
}

const fe32 = (x: bigint) => Buffer.from(x.toString(16).padStart(64, '0'), 'hex');
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};

/**
 * SHA-256 over the whole sale's public material, tiles in order. Any omitted, added, reordered or
 * substituted tile changes it, and with it the sale binding that every tile proof carries.
 */
export function manifestRoot(c: SaleCommon, tiles: readonly TilePublic[]): Buffer {
  const g = c.geometry;
  const h = createHash('sha256').update(MANIFEST_DOMAIN);
  for (const n of [g.width, g.height, g.tileW, g.tileH, g.logBlock, tiles.length]) h.update(u32(n));
  for (const x of [c.keyLock, ...c.buyerPk, ...c.ephPk]) h.update(fe32(x));
  for (const t of tiles) h.update(u32(t.tileIndex)).update(fe32(t.origCommitment)).update(fe32(t.previewCommitment)).update(fe32(t.ctCommitment));
  return h.digest();
}

/** Network id of Stellar testnet: SHA-256 of its passphrase, what Soroban's `env.ledger().network_id()` returns. */
export const networkId = (passphrase: string) => createHash('sha256').update(passphrase).digest();

/**
 * SHA-256(domain ‖ network id ‖ offerBinding(terms) ‖ manifestRoot), first byte cleared to stay a BN254
 * scalar. The HD escrow (`contract-hd`, `fund_hd`) recomputes and stores it: one value ties the 225 proofs
 * to this network, this contract and deal (inside offerBinding), these terms and this exact manifest.
 */
export function saleBinding(network: Buffer, offerBinding: bigint, root: Buffer): bigint {
  if (network.length !== 32) throw new Error('network id must be 32 bytes');
  const digest = createHash('sha256').update(SALE_DOMAIN).update(network).update(fe32(offerBinding)).update(root).digest();
  digest[0] = 0;
  return BigInt('0x' + digest.toString('hex'));
}

/** Public signals of tile proof `t`, in `TILE_PUBLIC_SIGNALS` order. */
export function tileSignals(c: SaleCommon, t: TilePublic, binding: bigint): string[] {
  return [BigInt(t.tileIndex), t.origCommitment, t.previewCommitment, t.ctCommitment, c.keyLock, ...c.buyerPk, ...c.ephPk, binding].map(String);
}

/** Full witness (private + public) for one tile. Never leaves the seller's machine. */
export function tileWitness(z: Zkcp, rgb: Uint8Array, sealed: HdSealed, index: number, binding: bigint, t = tilePublic(z, rgb, sealed, index)): Record<string, unknown> {
  return {
    rgb: Array.from(cropTile(rgb, sealed.geometry, index), String),
    ciphertext: sealed.ciphertexts[index]!.map(String),
    keySecret: sealed.secrets.keySecret.toString(),
    ephSk: sealed.secrets.eph.sk.toString(),
    tileIndex: String(index),
    origCommitment: t.origCommitment.toString(),
    previewCommitment: t.previewCommitment.toString(),
    ctCommitment: t.ctCommitment.toString(),
    keyLock: sealed.keyLock.toString(),
    buyerPk: sealed.buyerPk.map(String),
    ephPk: sealed.ephPk.map(String),
    saleBinding: binding.toString(),
  };
}
