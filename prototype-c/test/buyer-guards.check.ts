import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { pinnedVkey } from '../src/hd/buyer.ts';
import { previewRgb, type SalePackage } from '../src/hd/package.ts';
import { HD_1080P } from '../src/hd/tiles.ts';
import { decodePngRgb } from '../src/png.ts';

// A seller-supplied preview and the buyer's local verification key are the two inputs the buyer must not trust blindly.

function chunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, data, Buffer.alloc(4)]); // CRC is not checked by the decoder
}

function png(width: number, height: number, idat: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', new Uint8Array())]);
}

const previewW = HD_1080P.width >> HD_1080P.logBlock;
const previewH = HD_1080P.height >> HD_1080P.logBlock;
const saleWith = (previewPng: Uint8Array) => ({ previewPng, offer: { geometry: HD_1080P } }) as unknown as SalePackage;

test('a compressed bomb under the expected preview size stops at the size the header implies', () => {
  const bomb = deflateSync(Buffer.alloc(64 * 1024 * 1024));
  assert.throws(() => decodePngRgb(png(previewW, previewH, bomb)), /PNG data larger than its size/);
});

test('the preview is refused on its header size before any decompression', () => {
  const huge = png(100_000, 100_000, deflateSync(Buffer.alloc(1)));
  assert.throws(() => previewRgb(saleWith(huge)), /preview size does not match the photo/);
});

test('a chunk that runs past the end of the file is refused', () => {
  const file = png(previewW, previewH, deflateSync(Buffer.alloc(1)));
  file.writeUInt32BE(0x7fffffff, 33); // IDAT length
  assert.throws(() => decodePngRgb(file), /truncated PNG chunk/);
});

test('the verification key is used only when its bytes have the published digest', () => {
  const bytes = Buffer.from(JSON.stringify({ protocol: 'groth16', nPublic: 7 }));
  const digest = createHash('sha256').update(bytes).digest('hex');
  assert.deepEqual(pinnedVkey(bytes, digest), { protocol: 'groth16', nPublic: 7 });
});

test('a replaced local verification key is refused', () => {
  const published = createHash('sha256').update('the published key').digest('hex');
  assert.throws(() => pinnedVkey(Buffer.from('{"protocol":"groth16"}'), published), /verification key differs from the one the escrow names/);
});
