import { randomBytes } from 'node:crypto';
import { buildBabyjub, type BabyJub, type Point } from 'circomlibjs';
import { poseidonDecrypt, poseidonEncrypt } from '@zk-kit/poseidon-cipher';
import { createHasher, type Hasher } from './commit.ts';
import { FR, packBytes, unpackBytes } from './field.ts';

/** Baby Jubjub affine point as plain integers. */
export type PubKey = readonly [bigint, bigint];
export interface KeyPair {
  sk: bigint;
  pk: PubKey;
}

/** Each sale uses a fresh key, so a fixed nonce never encrypts two messages under one key. */
export const CIPHER_NONCE = 0n;
/** Zero elements padding the packed chunks to a multiple of the cipher rate (3): 2 for 892 chunks. */
export const padding = (chunks: number) => (3 - (chunks % 3)) % 3;

export interface SellerSecrets {
  /** Released on chain to get paid; useless without the agency's Baby Jubjub key. */
  keySecret: bigint;
  /** Ephemeral ECDH scalar, never released. */
  ephSk: bigint;
}

export interface Sealed {
  ciphertext: bigint[];
  ephPk: PubKey;
  keyLock: bigint;
  secrets: SellerSecrets;
}

export interface Zkcp {
  hasher: Hasher;
  newKeyPair(): KeyPair;
  randomFieldElement(): bigint;
  /** Returns undefined if `pk` is a canonical, non-identity point in Baby Jubjub's prime-order subgroup, else the failure reason. */
  validatePubKey(pk: PubKey): string | undefined;
  ecdh(sk: bigint, pk: PubKey): PubKey;
  keyLock(keySecret: bigint): bigint;
  cipherKey(shared: PubKey, keySecret: bigint): [bigint, bigint];
  seal(rgb: Uint8Array, buyerPk: PubKey, secrets?: SellerSecrets): Sealed;
  open(ciphertext: readonly bigint[], ephPk: PubKey, keySecret: bigint, buyerSk: bigint, byteLength: number): Uint8Array;
}

function randomBelow(bound: bigint): bigint {
  const bits = bound.toString(2).length;
  const mask = (1n << BigInt(bits)) - 1n;
  for (;;) {
    const v = BigInt('0x' + randomBytes(32).toString('hex')) & mask;
    if (v > 0n && v < bound) return v;
  }
}

export async function createZkcp(): Promise<Zkcp> {
  const hasher = await createHasher();
  const bj: BabyJub = await buildBabyjub();
  const toPub = (p: Point): PubKey => [bj.F.toObject(p[0]), bj.F.toObject(p[1])];
  const toPoint = (p: PubKey): Point => {
    const point: Point = [bj.F.e(p[0]), bj.F.e(p[1])];
    if (!bj.inCurve(point)) throw new Error('public key is not on Baby Jubjub');
    return point;
  };
  // An ephemeral or buyer key outside the prime-order subgroup (identity, small order, cofactor component)
  // makes the ECDH secret predictable, so anyone could decrypt once keySecret is published.
  const validatePubKey = (pk: PubKey): string | undefined => {
    if (pk[0] < 0n || pk[0] >= FR || pk[1] < 0n || pk[1] >= FR) return 'coordinate outside the field range';
    if (pk[0] === 0n && pk[1] === 1n) return 'identity point';
    const point: Point = [bj.F.e(pk[0]), bj.F.e(pk[1])];
    if (!bj.inCurve(point)) return 'point is not on Baby Jubjub';
    const q = bj.mulPointEscalar(point, bj.subOrder);
    if (bj.F.toObject(q[0]) !== 0n || bj.F.toObject(q[1]) !== 1n) return 'point is not in the prime-order subgroup';
    return undefined;
  };
  const ecdh = (sk: bigint, pk: PubKey): PubKey => {
    const err = validatePubKey(pk);
    if (err) throw new Error(`invalid public key: ${err}`);
    if (sk % bj.subOrder === 0n) throw new Error('invalid ECDH scalar: identity result');
    return toPub(bj.mulPointEscalar(toPoint(pk), sk));
  };
  const keyLock = (keySecret: bigint) => hasher.poseidon([keySecret]);
  const cipherKey = (shared: PubKey, keySecret: bigint): [bigint, bigint] => [
    hasher.poseidon([shared[0], shared[1], keySecret]),
    0n,
  ];

  return {
    hasher,
    ecdh,
    validatePubKey,
    keyLock,
    cipherKey,
    randomFieldElement: () => randomBelow(FR),
    newKeyPair() {
      const sk = randomBelow(bj.subOrder);
      return { sk, pk: toPub(bj.mulPointEscalar(bj.Base8, sk)) };
    },
    seal(rgb, buyerPk, secrets = { keySecret: randomBelow(FR), ephSk: randomBelow(bj.subOrder) }) {
      const plaintext = [...packBytes(rgb), ...Array<bigint>(padding(Math.ceil(rgb.length / 31))).fill(0n)];
      const key = cipherKey(ecdh(secrets.ephSk, buyerPk), secrets.keySecret);
      return {
        ciphertext: poseidonEncrypt(plaintext, key, CIPHER_NONCE),
        ephPk: toPub(bj.mulPointEscalar(bj.Base8, secrets.ephSk)),
        keyLock: keyLock(secrets.keySecret),
        secrets,
      };
    },
    open(ciphertext, ephPk, keySecret, buyerSk, byteLength) {
      const key = cipherKey(ecdh(buyerSk, ephPk), keySecret);
      const plain = poseidonDecrypt([...ciphertext], key, CIPHER_NONCE, ciphertext.length - 1);
      const pad = padding(Math.ceil(byteLength / 31));
      const chunks = plain.slice(0, plain.length - pad);
      if (plain.slice(plain.length - pad).some((x) => x !== 0n)) throw new Error('non-zero padding');
      return unpackBytes(chunks, byteLength);
    },
  };
}
