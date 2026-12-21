/** Tiling of a large RGB image: row-major tiles, each proven separately by `ZkcpTile(tileW, tileH, logBlock)`. */
export interface HdGeometry {
  width: number;
  height: number;
  tileW: number;
  tileH: number;
  /** Preview block side is 2^logBlock; blocks never straddle two tiles. */
  logBlock: number;
}

/** 1920×1080 → 15×15 tiles of 128×72 (same pixel count as the proven 128×72 photo), preview 240×135. */
export const HD_1080P: HdGeometry = { width: 1920, height: 1080, tileW: 128, tileH: 72, logBlock: 3 };

export function checkGeometry(g: HdGeometry): void {
  if (g.width % g.tileW !== 0 || g.height % g.tileH !== 0) throw new Error('tiles must divide the image');
  const block = 1 << g.logBlock;
  if (g.tileW % block !== 0 || g.tileH % block !== 0) throw new Error('preview blocks must divide the tile');
}

export const tilesPerRow = (g: HdGeometry) => g.width / g.tileW;
export const tileCount = (g: HdGeometry) => tilesPerRow(g) * (g.height / g.tileH);

function crop(rgb: Uint8Array, width: number, x0: number, y0: number, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) out.set(rgb.subarray(((y0 + y) * width + x0) * 3, ((y0 + y) * width + x0 + w) * 3), y * w * 3);
  return out;
}

const origin = (g: HdGeometry, index: number) => ({
  x: (index % tilesPerRow(g)) * g.tileW,
  y: Math.floor(index / tilesPerRow(g)) * g.tileH,
});

export function cropTile(rgb: Uint8Array, g: HdGeometry, index: number): Uint8Array {
  const { x, y } = origin(g, index);
  return crop(rgb, g.width, x, y, g.tileW, g.tileH);
}

export function placeTile(dst: Uint8Array, g: HdGeometry, index: number, tile: Uint8Array): void {
  const { x, y } = origin(g, index);
  for (let row = 0; row < g.tileH; row++) dst.set(tile.subarray(row * g.tileW * 3, (row + 1) * g.tileW * 3), ((y + row) * g.width + x) * 3);
}

/** The part of the whole-image preview that tile `index` proves. */
export function previewOfTile(preview: Uint8Array, g: HdGeometry, index: number): Uint8Array {
  const { x, y } = origin(g, index);
  return crop(preview, g.width >> g.logBlock, x >> g.logBlock, y >> g.logBlock, g.tileW >> g.logBlock, g.tileH >> g.logBlock);
}

/** Exact B×B integer mean (floor), B = 2^logBlock: the relation `BlockMeanBound` proves. */
export function blockMean(rgb: Uint8Array, width: number, height: number, logBlock: number): Uint8Array {
  const b = 1 << logBlock;
  const ow = width >> logBlock;
  const oh = height >> logBlock;
  const out = new Uint8Array(ow * oh * 3);
  for (let oy = 0; oy < oh; oy++) {
    for (let ox = 0; ox < ow; ox++) {
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let dy = 0; dy < b; dy++) for (let dx = 0; dx < b; dx++) sum += rgb[((oy * b + dy) * width + ox * b + dx) * 3 + c]!;
        out[(oy * ow + ox) * 3 + c] = sum >> (2 * logBlock);
      }
    }
  }
  return out;
}
