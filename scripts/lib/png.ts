// A tiny deterministic PNG encoder (8-bit RGB, no compression) that runs the same in Node and in
// the browser. Same pixels in, same bytes out: the file hash the escrow pins never depends on a
// zlib version.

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

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (const byte of bytes) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

class Writer {
  private bytes: number[] = [];
  u8(...values: number[]): this {
    this.bytes.push(...values);
    return this;
  }
  u16le(v: number): this {
    return this.u8(v & 0xff, (v >>> 8) & 0xff);
  }
  u32be(v: number): this {
    return this.u8((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
  }
  append(data: Uint8Array): this {
    for (const b of data) this.bytes.push(b);
    return this;
  }
  done(): Uint8Array {
    return Uint8Array.from(this.bytes);
  }
}

/** zlib stream made of "stored" deflate blocks (at most 65 535 bytes each). */
function zlibStored(data: Uint8Array): Uint8Array {
  const out = new Writer().u8(0x78, 0x01);
  let start = 0;
  do {
    const block = data.subarray(start, start + 0xffff);
    start += 0xffff;
    out.u8(start >= data.length ? 1 : 0).u16le(block.length).u16le(~block.length & 0xffff).append(block);
  } while (start < data.length);
  return out.u32be(adler32(data)).done();
}

function chunk(out: Writer, type: string, data: Uint8Array): void {
  const typed = new Writer().append(new TextEncoder().encode(type)).append(data).done();
  out.u32be(data.length).append(typed).u32be(crc32(typed));
}

/** Encodes `rgb` (3 bytes per pixel, row by row) as a PNG file. */
export function encodePng(width: number, height: number, rgb: Uint8Array): Uint8Array {
  const stride = width * 3;
  if (rgb.length !== stride * height) {
    throw new Error(`Expected ${stride * height} bytes of RGB, got ${rgb.length}`);
  }
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) raw.set(rgb.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);

  const out = new Writer().u8(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  chunk(out, 'IHDR', new Writer().u32be(width).u32be(height).u8(8, 2, 0, 0, 0).done());
  chunk(out, 'IDAT', zlibStored(raw));
  chunk(out, 'IEND', new Uint8Array());
  return out.done();
}
