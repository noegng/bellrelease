// Tiny pixel-art toolkit: seeded randomness, a 3×5 bitmap font, sprites from text maps, easing.
// Everything draws whole pixels on a low-resolution canvas that CSS scales up with `pixelated`.
// Adapted from the ClawCap comic (same team), trimmed to what BellRelease draws.

export type Ctx = CanvasRenderingContext2D;

/** Deterministic PRNG (mulberry32): the same seed always draws the same room. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function rect(ctx: Ctx, x: number, y: number, w: number, h: number, color: string, alpha = 1): void {
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  ctx.globalAlpha = 1;
}

/** Soft rectangular glow: stacked translucent rectangles, stays blocky on purpose. */
export function glow(ctx: Ctx, x: number, y: number, w: number, h: number, color: string, strength = 0.18, spread = 3): void {
  for (let i = spread; i >= 1; i -= 1) {
    rect(ctx, x - i * 2, y - i * 2, w + i * 4, h + i * 4, color, strength / i);
  }
}

/** Bresenham line, `size` pixels thick. */
export function line(ctx: Ctx, x0: number, y0: number, x1: number, y1: number, color: string, size = 1): void {
  let x = Math.round(x0);
  let y = Math.round(y0);
  const tx = Math.round(x1);
  const ty = Math.round(y1);
  const dx = Math.abs(tx - x);
  const dy = -Math.abs(ty - y);
  const sx = x < tx ? 1 : -1;
  const sy = y < ty ? 1 : -1;
  let err = dx + dy;
  ctx.fillStyle = color;
  for (;;) {
    ctx.fillRect(x, y, size, size);
    if (x === tx && y === ty) return;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y += sy;
    }
  }
}

// 3×5 glyphs, rows top to bottom, '1' = ink.
const GLYPHS: Record<string, string> = {
  A: '010101111101101', B: '110101110101110', C: '011100100100011', D: '110101101101110',
  E: '111100110100111', F: '111100110100100', G: '011100101101011', H: '101101111101101',
  I: '111010010010111', J: '001001001101010', K: '101101110101101', L: '100100100100111',
  M: '101111111101101', N: '110101101101101', O: '010101101101010', P: '110101110100100',
  Q: '010101101110011', R: '110101110101101', S: '011100010001110', T: '111010010010010',
  U: '101101101101111', V: '101101101101010', W: '101101111111101', X: '101101010101101',
  Y: '101101010010010', Z: '111001010100111',
  '0': '111101101101111', '1': '010110010010111', '2': '110001010100111', '3': '110001010001110',
  '4': '101101111001001', '5': '111100110001110', '6': '011100111101111', '7': '111001010010010',
  '8': '111101111101111', '9': '111101111001110',
  ' ': '000000000000000', '.': '000000000000010', ':': '000010000010000', '-': '000000111000000',
  '!': '010010010000010', '?': '110001010000010', '/': '001001010100100', '#': '101111101111101',
  '>': '100010001010100', '<': '001010100010001', "'": '010010000000000', '+': '000010111010000',
  '=': '000111000111000', '(': '010100100100010', ')': '010001001001010', '×': '000101010101000',
};

export function textWidth(text: string, scale = 1): number {
  return text.length === 0 ? 0 : (text.length * 4 - 1) * scale;
}

/** Draws uppercase pixel text; returns the width drawn. */
export function text(ctx: Ctx, str: string, x: number, y: number, color: string, scale = 1, alpha = 1): number {
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  // Typographic apostrophes from the captions map to the font's straight one.
  const upper = str.toUpperCase().replace(/[’‘]/g, "'");
  for (let i = 0; i < upper.length; i += 1) {
    const glyph = GLYPHS[upper[i] ?? ' '] ?? GLYPHS['?']!;
    for (let p = 0; p < 15; p += 1) {
      if (glyph[p] === '1') {
        ctx.fillRect(Math.round(x) + (i * 4 + (p % 3)) * scale, Math.round(y) + Math.floor(p / 3) * scale, scale, scale);
      }
    }
  }
  ctx.globalAlpha = 1;
  return textWidth(upper, scale);
}

/** Neon text: a dim halo one pixel around, then the bright tube. */
export function neonText(ctx: Ctx, str: string, x: number, y: number, color: string, on: boolean, scale = 1): void {
  if (!on) {
    text(ctx, str, x, y, color, scale, 0.22);
    return;
  }
  const w = textWidth(str, scale);
  rect(ctx, x - 3, y - 3, w + 6, 5 * scale + 6, color, 0.12);
  for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
    text(ctx, str, x + dx, y + dy, color, scale, 0.35);
  }
  text(ctx, str, x, y, '#ffffff', scale, 0.9);
  text(ctx, str, x, y, color, scale, 0.55);
}

export type Sprite = { w: number; h: number; rows: readonly string[]; palette: Readonly<Record<string, string>> };

export function sprite(rows: readonly string[], palette: Readonly<Record<string, string>>): Sprite {
  const w = rows[0]?.length ?? 0;
  if (rows.some((row) => row.length !== w)) {
    throw new Error('Sprite rows must share one width');
  }
  return { w, h: rows.length, rows, palette };
}

export function drawSprite(ctx: Ctx, s: Sprite, x: number, y: number, opts: { flipY?: boolean; alpha?: number; scale?: number } = {}): void {
  const { flipY = false, alpha = 1, scale = 1 } = opts;
  ctx.globalAlpha = alpha;
  const ox = Math.round(x);
  const oy = Math.round(y);
  for (let r = 0; r < s.h; r += 1) {
    const row = s.rows[flipY ? s.h - 1 - r : r]!;
    for (let c = 0; c < s.w; c += 1) {
      const color = s.palette[row[c]!];
      if (color) {
        ctx.fillStyle = color;
        ctx.fillRect(ox + c * scale, oy + r * scale, scale, scale);
      }
    }
  }
  ctx.globalAlpha = 1;
}

export const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
/** Progress of `t` through [a, b], clamped to 0..1. */
export const seg = (t: number, a: number, b: number): number => clamp01((t - a) / (b - a));
export const easeOut = (p: number): number => 1 - (1 - p) ** 3;
export const easeInOut = (p: number): number => (p < 0.5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2);
export const lerp = (a: number, b: number, p: number): number => a + (b - a) * p;

/** Scale2x (EPX): doubles a sprite and rounds its diagonals, so it grows without coarser pixels. */
export function scale2x(s: Sprite): Sprite {
  const at = (r: number, c: number): string => s.rows[r]?.[c] ?? '.';
  const rows: string[] = [];
  for (let r = 0; r < s.h; r += 1) {
    let top = '';
    let bottom = '';
    for (let c = 0; c < s.w; c += 1) {
      const p = at(r, c);
      const a = at(r - 1, c);
      const b = at(r, c + 1);
      const cc = at(r, c - 1);
      const d = at(r + 1, c);
      top += (cc === a && cc !== d && a !== b ? a : p) + (a === b && a !== cc && b !== d ? b : p);
      bottom += (d === cc && d !== b && cc !== a ? cc : p) + (b === d && b !== a && d !== cc ? d : p);
    }
    rows.push(top, bottom);
  }
  return sprite(rows, s.palette);
}
