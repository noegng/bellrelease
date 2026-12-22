import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { Keypair, StrKey } from '@stellar/stellar-sdk';

export const CONTAINER_MAGIC = Uint8Array.from([0x42, 0x52, 0x4c, 0x56, 0x31, 0x00]); // "BRLV1\0"
export const AES_256_KEY_BYTES = 32;
export const AES_GCM_IV_BYTES = 12;
export const AES_GCM_TAG_BYTES = 16;
export const ML_KEM_768_PK_BYTES = 1184;
export const ML_KEM_768_SK_BYTES = 2400;
export const ML_KEM_768_CT_BYTES = 1088;

const textEncoder = new TextEncoder();

export interface DealBinding {
  networkPassphrase: string;
  contractId: string;
  dealIdHex: string;
  sellerPublicKey: string;
  buyerPublicKey: string;
  custodianPublicKey: string;
  buyerKemPkSha256Hex: string;
  zkVerifierContractId: string;
  origCommitmentHex: string;
  previewCommitmentHex: string;
  pngSha256Hex: string;
}

export interface KemKeypair {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
  publicKeySha256Hex: string;
}

export interface EncryptedContentResult {
  containerBytes: Uint8Array;
  ciphertextSha256Hex: string;
  ivHex: string;
  authTagHex: string;
  cek: Uint8Array;
}

export interface KeyEnvelope {
  version: 'bellrelease-mlkem768-aes256gcm-v1';
  kemCiphertextHex: string;
  wrapIvHex: string;
  wrappedCekHex: string;
  wrapTagHex: string;
}

export interface SealedKeyEnvelope {
  envelope: KeyEnvelope;
  envelopeBytes: Uint8Array;
  envelopeSaltHex: string;
  envelopeCommitmentHex: string;
}

export interface WithdrawalRequest {
  domain: 'bellrelease:key-withdraw:v1';
  networkPassphrase: string;
  contractId: string;
  dealIdHex: string;
  requesterPublicKey: string;
  paymentTxHash: string;
  nonceHex: string;
  signatureHex: string;
}

export interface DecodedPng {
  width: number;
  height: number;
  rgb: Uint8Array;
}

export function sha256(data: Uint8Array): Uint8Array {
  return new Uint8Array(createHash('sha256').update(data).digest());
}

export function sha256Utf8(text: string): Uint8Array {
  return sha256(textEncoder.encode(text));
}

export function bytesToHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('hex');
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith('0x') || hex.startsWith('0X') ? hex.slice(2) : hex;
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error(`Invalid hex string (length ${clean.length})`);
  }
  return new Uint8Array(Buffer.from(clean, 'hex'));
}

export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function assertLen(name: string, bytes: Uint8Array, expected: number): void {
  if (bytes.length !== expected) {
    throw new Error(`${name} must be ${expected} bytes, got ${bytes.length}`);
  }
}

function u32be(n: number): Uint8Array {
  const buf = new Uint8Array(4);
  new DataView(buf.buffer).setUint32(0, n >>> 0, false);
  return buf;
}

function readU32be(bytes: Uint8Array, offset: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0, false);
}

// --- Deterministic PNG decoder (8-bit RGB) + exact 2x2 average downscaler ---

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

export function decodeRgbPng(pngBytes: Uint8Array): DecodedPng {
  const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (pngBytes.length < 33) throw new Error('PNG too short');
  for (let i = 0; i < 8; i++) {
    if (pngBytes[i] !== PNG_SIG[i]) throw new Error('Invalid PNG signature');
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let sawIhdr = false;
  let sawIend = false;
  const idatChunks: Uint8Array[] = [];

  while (offset + 12 <= pngBytes.length) {
    const length = readU32be(pngBytes, offset);
    const typeBytes = pngBytes.subarray(offset + 4, offset + 8);
    const type = Buffer.from(typeBytes).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > pngBytes.length) throw new Error(`Truncated PNG chunk ${type}`);

    const expectedCrc = readU32be(pngBytes, dataEnd);
    const actualCrc = crc32(pngBytes.subarray(offset + 4, dataEnd));
    if (actualCrc !== expectedCrc) throw new Error(`PNG CRC mismatch in chunk ${type}`);

    const data = pngBytes.subarray(dataStart, dataEnd);
    if (type === 'IHDR') {
      if (length !== 13) throw new Error('Invalid IHDR length');
      width = readU32be(data, 0);
      height = readU32be(data, 4);
      const bitDepth = data[8];
      const colorType = data[9];
      const compression = data[10];
      const filter = data[11];
      const interlace = data[12];
      if (bitDepth !== 8 || colorType !== 2 || compression !== 0 || filter !== 0 || interlace !== 0) {
        throw new Error('Unsupported PNG format: expected 8-bit non-interlaced RGB');
      }
      sawIhdr = true;
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      sawIend = true;
      break;
    }
    offset = dataEnd + 4;
  }

  if (!sawIhdr || !sawIend || idatChunks.length === 0) {
    throw new Error('Incomplete PNG structure');
  }
  const inflated = new Uint8Array(inflateSync(concatBytes(...idatChunks)));
  const stride = width * 3;
  if (inflated.length !== height * (stride + 1)) {
    throw new Error(`Unexpected inflated PNG scanline length: ${inflated.length}`);
  }

  const rgb = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const rowIn = y * (stride + 1);
    const filterType = inflated[rowIn]!;
    const rowOut = y * stride;
    for (let x = 0; x < stride; x++) {
      const raw = inflated[rowIn + 1 + x]!;
      const left = x >= 3 ? rgb[rowOut + x - 3]! : 0;
      const up = y > 0 ? rgb[rowOut - stride + x]! : 0;
      const upLeft = x >= 3 && y > 0 ? rgb[rowOut - stride + x - 3]! : 0;
      let val = raw;
      if (filterType === 0) val = raw;
      else if (filterType === 1) val = (raw + left) & 0xff;
      else if (filterType === 2) val = (raw + up) & 0xff;
      else if (filterType === 3) val = (raw + ((left + up) >> 1)) & 0xff;
      else if (filterType === 4) val = (raw + paethPredictor(left, up, upLeft)) & 0xff;
      else throw new Error(`Unsupported PNG scanline filter ${filterType}`);
      rgb[rowOut + x] = val;
    }
  }
  return { width, height, rgb };
}

/** Exact 2x2 floor-average RGB downscaler matching `zk/circuits/resize_2x2_bound_lib.circom`. */
export function downsample2x2Rgb(rgb: Uint8Array, width: number, height: number): Uint8Array {
  if (width % 2 !== 0 || height % 2 !== 0) {
    throw new Error('Image dimensions must be even for 2x2 downsampling');
  }
  const outW = width / 2;
  const outH = height / 2;
  const out = new Uint8Array(outW * outH * 3);
  for (let oy = 0; oy < outH; oy++) {
    for (let ox = 0; ox < outW; ox++) {
      for (let c = 0; c < 3; c++) {
        const i00 = (2 * oy * width + 2 * ox) * 3 + c;
        const i01 = (2 * oy * width + (2 * ox + 1)) * 3 + c;
        const i10 = ((2 * oy + 1) * width + 2 * ox) * 3 + c;
        const i11 = ((2 * oy + 1) * width + (2 * ox + 1)) * 3 + c;
        out[(oy * outW + ox) * 3 + c] =
          (rgb[i00]! + rgb[i01]! + rgb[i10]! + rgb[i11]!) >> 2;
      }
    }
  }
  return out;
}

// --- Structured AAD & Authenticated Encryption (AES-256-GCM) ---

export function buildContentAad(binding: DealBinding): Uint8Array {
  const networkId = sha256Utf8(binding.networkPassphrase);
  const contractId32 = new Uint8Array(StrKey.decodeContract(binding.contractId));
  const dealId32 = hexToBytes(binding.dealIdHex);
  const buyerHash32 = sha256Utf8(binding.buyerPublicKey);
  const buyerKemPkHash32 = hexToBytes(binding.buyerKemPkSha256Hex);
  const orig32 = hexToBytes(binding.origCommitmentHex);
  const preview32 = hexToBytes(binding.previewCommitmentHex);
  const pngHash32 = hexToBytes(binding.pngSha256Hex);
  assertLen('dealId', dealId32, 32);
  assertLen('buyerKemPkSha256', buyerKemPkHash32, 32);
  assertLen('origCommitment', orig32, 32);
  assertLen('previewCommitment', preview32, 32);
  assertLen('pngSha256', pngHash32, 32);
  return concatBytes(
    textEncoder.encode('bellrelease:delivery:aead:v1'),
    networkId,
    contractId32,
    dealId32,
    buyerHash32,
    buyerKemPkHash32,
    orig32,
    preview32,
    pngHash32,
  );
}

export function encryptContent(
  plaintext: Uint8Array,
  binding: DealBinding,
  providedCek?: Uint8Array,
  providedIv?: Uint8Array,
): EncryptedContentResult {
  const cek = providedCek ? new Uint8Array(providedCek) : new Uint8Array(randomBytes(AES_256_KEY_BYTES));
  const iv = providedIv ? new Uint8Array(providedIv) : new Uint8Array(randomBytes(AES_GCM_IV_BYTES));
  assertLen('cek', cek, AES_256_KEY_BYTES);
  assertLen('iv', iv, AES_GCM_IV_BYTES);

  const aad = buildContentAad(binding);
  const cipher = createCipheriv('aes-256-gcm', cek, iv);
  cipher.setAAD(aad);
  const ciphertext = concatBytes(new Uint8Array(cipher.update(plaintext)), new Uint8Array(cipher.final()));
  const authTag = new Uint8Array(cipher.getAuthTag());
  assertLen('authTag', authTag, AES_GCM_TAG_BYTES);

  const containerBytes = concatBytes(CONTAINER_MAGIC, iv, u32be(ciphertext.length), ciphertext, authTag);
  const ciphertextSha256Hex = bytesToHex(sha256(containerBytes));

  return {
    containerBytes,
    ciphertextSha256Hex,
    ivHex: bytesToHex(iv),
    authTagHex: bytesToHex(authTag),
    cek,
  };
}

export function decryptContent(
  containerBytes: Uint8Array,
  cek: Uint8Array,
  binding: DealBinding,
): Uint8Array {
  assertLen('cek', cek, AES_256_KEY_BYTES);
  const headerLen = CONTAINER_MAGIC.length + AES_GCM_IV_BYTES + 4;
  if (containerBytes.length < headerLen + AES_GCM_TAG_BYTES) {
    throw new Error('Encrypted container too short');
  }
  for (let i = 0; i < CONTAINER_MAGIC.length; i++) {
    if (containerBytes[i] !== CONTAINER_MAGIC[i]) {
      throw new Error('Invalid encrypted container magic');
    }
  }
  const iv = containerBytes.subarray(CONTAINER_MAGIC.length, CONTAINER_MAGIC.length + AES_GCM_IV_BYTES);
  const ctLen = readU32be(containerBytes, CONTAINER_MAGIC.length + AES_GCM_IV_BYTES);
  if (containerBytes.length !== headerLen + ctLen + AES_GCM_TAG_BYTES) {
    throw new Error('Encrypted container length mismatch');
  }
  const ciphertext = containerBytes.subarray(headerLen, headerLen + ctLen);
  const authTag = containerBytes.subarray(headerLen + ctLen);

  const aad = buildContentAad(binding);
  const decipher = createDecipheriv('aes-256-gcm', cek, iv);
  decipher.setAAD(aad);
  decipher.setAuthTag(authTag);
  return concatBytes(new Uint8Array(decipher.update(ciphertext)), new Uint8Array(decipher.final()));
}

// --- Post-quantum ML-KEM-768 (FIPS 203) + HKDF-SHA256 + AES-256-GCM Key Wrapping ---

export function generateKemKeypair(seed?: Uint8Array): KemKeypair {
  const { publicKey, secretKey } = ml_kem768.keygen(seed);
  assertLen('ml_kem768.publicKey', publicKey, ML_KEM_768_PK_BYTES);
  assertLen('ml_kem768.secretKey', secretKey, ML_KEM_768_SK_BYTES);
  return {
    publicKey,
    secretKey,
    publicKeySha256Hex: bytesToHex(sha256(publicKey)),
  };
}

function buildWrapContext(
  domain: string,
  binding: DealBinding,
  ciphertextSha256Hex: string,
): Uint8Array {
  const ctHash32 = hexToBytes(ciphertextSha256Hex);
  assertLen('ciphertextSha256', ctHash32, 32);
  return concatBytes(textEncoder.encode(domain), buildContentAad(binding), ctHash32);
}

function serializeKeyEnvelope(envelope: KeyEnvelope): Uint8Array {
  const kemCt = hexToBytes(envelope.kemCiphertextHex);
  const iv = hexToBytes(envelope.wrapIvHex);
  const wrapped = hexToBytes(envelope.wrappedCekHex);
  const tag = hexToBytes(envelope.wrapTagHex);
  assertLen('kemCiphertext', kemCt, ML_KEM_768_CT_BYTES);
  assertLen('wrapIv', iv, AES_GCM_IV_BYTES);
  assertLen('wrappedCek', wrapped, AES_256_KEY_BYTES);
  assertLen('wrapTag', tag, AES_GCM_TAG_BYTES);
  return concatBytes(textEncoder.encode(envelope.version), kemCt, iv, wrapped, tag);
}

function wrapKeyWithKem(
  domain: string,
  cek: Uint8Array,
  recipientKemPk: Uint8Array,
  binding: DealBinding,
  ciphertextSha256Hex: string,
): KeyEnvelope {
  assertLen('cek', cek, AES_256_KEY_BYTES);
  assertLen('recipientKemPk', recipientKemPk, ML_KEM_768_PK_BYTES);
  const { cipherText, sharedSecret } = ml_kem768.encapsulate(recipientKemPk);
  const info = buildWrapContext(domain, binding, ciphertextSha256Hex);
  const wrapKey = new Uint8Array(
    hkdfSync('sha256', sharedSecret, hexToBytes(binding.dealIdHex), info, AES_256_KEY_BYTES),
  );
  const wrapIv = new Uint8Array(randomBytes(AES_GCM_IV_BYTES));
  const cipher = createCipheriv('aes-256-gcm', wrapKey, wrapIv);
  cipher.setAAD(info);
  const wrappedCek = concatBytes(new Uint8Array(cipher.update(cek)), new Uint8Array(cipher.final()));
  const wrapTag = new Uint8Array(cipher.getAuthTag());

  return {
    version: 'bellrelease-mlkem768-aes256gcm-v1',
    kemCiphertextHex: bytesToHex(cipherText),
    wrapIvHex: bytesToHex(wrapIv),
    wrappedCekHex: bytesToHex(wrappedCek),
    wrapTagHex: bytesToHex(wrapTag),
  };
}

function unwrapKeyWithKem(
  domain: string,
  envelope: KeyEnvelope,
  recipientKemSk: Uint8Array,
  binding: DealBinding,
  ciphertextSha256Hex: string,
): Uint8Array {
  assertLen('recipientKemSk', recipientKemSk, ML_KEM_768_SK_BYTES);
  const kemCt = hexToBytes(envelope.kemCiphertextHex);
  const wrapIv = hexToBytes(envelope.wrapIvHex);
  const wrappedCek = hexToBytes(envelope.wrappedCekHex);
  const wrapTag = hexToBytes(envelope.wrapTagHex);
  assertLen('kemCiphertext', kemCt, ML_KEM_768_CT_BYTES);
  assertLen('wrapIv', wrapIv, AES_GCM_IV_BYTES);
  assertLen('wrappedCek', wrappedCek, AES_256_KEY_BYTES);
  assertLen('wrapTag', wrapTag, AES_GCM_TAG_BYTES);

  const sharedSecret = ml_kem768.decapsulate(kemCt, recipientKemSk);
  const info = buildWrapContext(domain, binding, ciphertextSha256Hex);
  const wrapKey = new Uint8Array(
    hkdfSync('sha256', sharedSecret, hexToBytes(binding.dealIdHex), info, AES_256_KEY_BYTES),
  );
  const decipher = createDecipheriv('aes-256-gcm', wrapKey, wrapIv);
  decipher.setAAD(info);
  decipher.setAuthTag(wrapTag);
  return concatBytes(new Uint8Array(decipher.update(wrappedCek)), new Uint8Array(decipher.final()));
}

export function computeEnvelopeCommitment(
  envelope: KeyEnvelope,
  envelopeSaltHex: string,
  dealIdHex: string,
): string {
  const salt = hexToBytes(envelopeSaltHex);
  const dealId = hexToBytes(dealIdHex);
  assertLen('envelopeSalt', salt, 32);
  assertLen('dealId', dealId, 32);
  const envelopeBytes = serializeKeyEnvelope(envelope);
  return bytesToHex(
    sha256(concatBytes(textEncoder.encode('bellrelease:envelope-commit:v1'), dealId, salt, envelopeBytes)),
  );
}

export function sealKeyEnvelope(
  cek: Uint8Array,
  buyerKemPk: Uint8Array,
  binding: DealBinding,
  ciphertextSha256Hex: string,
  providedSalt?: Uint8Array,
): SealedKeyEnvelope {
  const envelope = wrapKeyWithKem(
    'bellrelease:buyer-key-envelope:v1',
    cek,
    buyerKemPk,
    binding,
    ciphertextSha256Hex,
  );
  const salt = providedSalt ? new Uint8Array(providedSalt) : new Uint8Array(randomBytes(32));
  assertLen('envelopeSalt', salt, 32);
  const envelopeSaltHex = bytesToHex(salt);
  const envelopeBytes = serializeKeyEnvelope(envelope);
  const envelopeCommitmentHex = computeEnvelopeCommitment(envelope, envelopeSaltHex, binding.dealIdHex);
  return { envelope, envelopeBytes, envelopeSaltHex, envelopeCommitmentHex };
}

export function verifyEnvelopeCommitment(
  envelope: KeyEnvelope,
  envelopeSaltHex: string,
  dealIdHex: string,
  expectedCommitmentHex: string,
): boolean {
  try {
    const actual = hexToBytes(computeEnvelopeCommitment(envelope, envelopeSaltHex, dealIdHex));
    const expected = hexToBytes(expectedCommitmentHex);
    return constantTimeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function openKeyEnvelope(
  envelope: KeyEnvelope,
  buyerKemSk: Uint8Array,
  binding: DealBinding,
  ciphertextSha256Hex: string,
): Uint8Array {
  return unwrapKeyWithKem(
    'bellrelease:buyer-key-envelope:v1',
    envelope,
    buyerKemSk,
    binding,
    ciphertextSha256Hex,
  );
}

export function sealForCustodian(
  cek: Uint8Array,
  custodianKemPk: Uint8Array,
  binding: DealBinding,
  ciphertextSha256Hex: string,
): KeyEnvelope {
  return wrapKeyWithKem(
    'bellrelease:custodian-intake:v1',
    cek,
    custodianKemPk,
    binding,
    ciphertextSha256Hex,
  );
}

export function openByCustodian(
  envelope: KeyEnvelope,
  custodianKemSk: Uint8Array,
  binding: DealBinding,
  ciphertextSha256Hex: string,
): Uint8Array {
  return unwrapKeyWithKem(
    'bellrelease:custodian-intake:v1',
    envelope,
    custodianKemSk,
    binding,
    ciphertextSha256Hex,
  );
}

// --- Buyer Ed25519 Signed Withdrawal Request ---

function canonicalWithdrawalPayload(params: Omit<WithdrawalRequest, 'signatureHex'>): Uint8Array {
  return concatBytes(
    textEncoder.encode(params.domain),
    sha256Utf8(params.networkPassphrase),
    new Uint8Array(StrKey.decodeContract(params.contractId)),
    hexToBytes(params.dealIdHex),
    sha256Utf8(params.requesterPublicKey),
    hexToBytes(params.paymentTxHash),
    hexToBytes(params.nonceHex),
  );
}

export function signWithdrawalRequest(
  buyerKeypair: Keypair,
  params: {
    networkPassphrase: string;
    contractId: string;
    dealIdHex: string;
    paymentTxHash: string;
    nonceHex: string;
  },
): WithdrawalRequest {
  const base: Omit<WithdrawalRequest, 'signatureHex'> = {
    domain: 'bellrelease:key-withdraw:v1',
    networkPassphrase: params.networkPassphrase,
    contractId: params.contractId,
    dealIdHex: params.dealIdHex,
    requesterPublicKey: buyerKeypair.publicKey(),
    paymentTxHash: params.paymentTxHash,
    nonceHex: params.nonceHex,
  };
  const sig = buyerKeypair.sign(Buffer.from(canonicalWithdrawalPayload(base)));
  return { ...base, signatureHex: bytesToHex(new Uint8Array(sig)) };
}

export function verifyWithdrawalRequest(request: WithdrawalRequest): boolean {
  try {
    if (request.domain !== 'bellrelease:key-withdraw:v1') return false;
    const { signatureHex, ...base } = request;
    const kp = Keypair.fromPublicKey(request.requesterPublicKey);
    return kp.verify(
      Buffer.from(canonicalWithdrawalPayload(base)),
      Buffer.from(hexToBytes(signatureHex)),
    );
  } catch {
    return false;
  }
}

// --- Secret & Key Leakage Guards ---

const STELLAR_SECRET_SEED_REGEX = /\bS[A-Z2-7]{55}\b/g;
const ML_KEM_SECRET_HEX_REGEX = /\b[0-9a-fA-F]{4800}\b/g;
const FORBIDDEN_FIELD_REGEX =
  /(secret|private|seed|mnemonic|cek|envelopesalt|wrapkey|sharedsecret|pqsk|_sk$)/i;

function scanSecrets(value: unknown, path: string, leaks: string[]): void {
  if (typeof value === 'string') {
    STELLAR_SECRET_SEED_REGEX.lastIndex = 0;
    if (STELLAR_SECRET_SEED_REGEX.test(value)) {
      leaks.push(`Stellar secret seed detected at ${path}`);
    }
    ML_KEM_SECRET_HEX_REGEX.lastIndex = 0;
    if (ML_KEM_SECRET_HEX_REGEX.test(value)) {
      leaks.push(`ML-KEM-768 secret key hex detected at ${path}`);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) scanSecrets(value[i], `${path}[${i}]`, leaks);
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const child = path ? `${path}.${k}` : k;
      if (FORBIDDEN_FIELD_REGEX.test(k)) {
        leaks.push(`Forbidden secret field name "${k}" at ${child}`);
      }
      scanSecrets(v, child, leaks);
    }
  }
}

export function findSecretLeaks(value: unknown): string[] {
  const leaks: string[] = [];
  scanSecrets(value, '$', leaks);
  return leaks;
}

export function assertNoSecretLeaks(value: unknown, label = 'artifact'): void {
  const leaks = findSecretLeaks(value);
  if (leaks.length > 0) {
    throw new Error(`Secret leak detected in ${label}: ${leaks.join('; ')}`);
  }
}

/** Verifies that none of `forbiddenSecrets` appear raw, hex-encoded, or base64-encoded inside `haystack`. */
export function assertNoKeyMaterialInBytes(
  haystack: Uint8Array | string,
  forbiddenSecrets: Uint8Array[],
  label: string,
): void {
  const rawBuf = typeof haystack === 'string' ? Buffer.from(haystack, 'utf8') : Buffer.from(haystack);
  const textView = typeof haystack === 'string' ? haystack : rawBuf.toString('hex');
  for (let i = 0; i < forbiddenSecrets.length; i++) {
    const secret = forbiddenSecrets[i]!;
    if (secret.length < 8) continue;
    if (rawBuf.includes(Buffer.from(secret))) {
      throw new Error(`Raw secret material #${i} leaked inside ${label}`);
    }
    const hex = bytesToHex(secret);
    if (textView.toLowerCase().includes(hex.toLowerCase())) {
      throw new Error(`Hex secret material #${i} leaked inside ${label}`);
    }
    const b64 = Buffer.from(secret).toString('base64');
    if (typeof haystack === 'string' && haystack.includes(b64)) {
      throw new Error(`Base64 secret material #${i} leaked inside ${label}`);
    }
  }
}
