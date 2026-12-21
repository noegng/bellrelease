/** BN254 scalar field order r. */
export const FR = 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001n;
export const BYTES_PER_FE = 31;

/** Packs bytes 31 per field element, little-endian inside each chunk (same as `ByteArrayPoseidonCommitment`). */
export function packBytes(bytes: Uint8Array): bigint[] {
  const out: bigint[] = [];
  for (let start = 0; start < bytes.length; start += BYTES_PER_FE) {
    let v = 0n;
    const end = Math.min(start + BYTES_PER_FE, bytes.length);
    for (let i = end - 1; i >= start; i--) v = (v << 8n) | BigInt(bytes[i]!);
    out.push(v);
  }
  return out;
}

/** Inverse of `packBytes` for a known byte length; rejects any chunk that does not fit. */
export function unpackBytes(chunks: readonly bigint[], length: number): Uint8Array {
  if (chunks.length !== Math.ceil(length / BYTES_PER_FE)) throw new Error('chunk count does not match length');
  const out = new Uint8Array(length);
  chunks.forEach((chunk, k) => {
    let v = chunk;
    const n = Math.min(BYTES_PER_FE, length - k * BYTES_PER_FE);
    for (let i = 0; i < n; i++) {
      out[k * BYTES_PER_FE + i] = Number(v & 0xffn);
      v >>= 8n;
    }
    if (v !== 0n) throw new Error(`chunk ${k} does not encode ${n} bytes`);
  });
  return out;
}
