// Every drawing in the comic, generated in code: no image files. Two rooms (Amara's darkroom under a
// red safelight, the agency's night desk under tungsten lamps), an archive for the epilogue, and the
// props of the story: the print, the seals, the bell, the strongbox, the coins.
import { drawSprite, glow, line, neonText, rect, rng, scale2x, sprite, text, textWidth, type Ctx } from './pixel';

export const W = 480;
export const H = 270;

export const P = {
  ink: '#0b0606',
  // darkroom
  red0: '#120506',
  red1: '#1f080a',
  red2: '#34100f',
  safe: '#ff3a2a',
  safeDim: '#8c1a14',
  // night desk
  night0: '#0f0c10',
  night1: '#1a1418',
  night2: '#2a2024',
  wood: '#2e211b',
  woodHi: '#4d382b',
  tungsten: '#ffcf7a',
  amber: '#ffab3d',
  coral: '#ff7a59',
  // paper and props
  paper: '#f2e8d5',
  paperDim: '#c9bca4',
  brass: '#e2b04a',
  brassHi: '#ffe08a',
  brassDk: '#8a5f1c',
  steel: '#5a5462',
  steelHi: '#8a8394',
  steelDk: '#2c2830',
  seal: '#e8962e',
  sealHi: '#ffd27a',
  sealDk: '#8f4f12',
  agency: '#3fb59a',
  agencyHi: '#a8f0d8',
  agencyDk: '#1f6b5a',
  frost: '#d6efff',
  frostDk: '#86b4d8',
  crack: '#ff3b3b',
  quantum: '#c9a8ff',
  white: '#ffffff',
} as const;

// ---------------------------------------------------------------- characters

const AMARA = scale2x(sprite(
  [
    '....hhhh....',
    '...hhhhhh...',
    '..hhhhhhhh..',
    '..hhsssshh..',
    '..hsksskhh..',
    '...ssssss...',
    '....sSSs....',
    '..jjjtjjjj..',
    '.jjjjjtjjjj.',
    '.jjjjcctjjj.',
    '.jjjcLLcjjj.',
    '.sjjjccjjjs.',
    '.sJjjjjjjJs.',
    '..JjjjjjjJ..',
    '..pppppppp..',
    '..ppp..ppp..',
    '..ppp..ppp..',
    '..ppp..ppp..',
    '..ppp..ppp..',
    '..ppp..ppp..',
    '.bbbb..bbbb.',
    '.bbbb..bbbb.',
  ],
  {
    h: '#1a0f0c', s: '#7a4a32', S: '#5c3524', k: P.ink, j: '#5d7040', J: '#3b4a28',
    t: '#b0563a', c: '#222226', L: '#8fb3c8', p: '#2a2430', b: '#120c0c',
  },
));

const EDITOR = scale2x(sprite(
  [
    '....gggg....',
    '...gggggg...',
    '..gggggggg..',
    '..gssssssg..',
    '..skkskkss..',
    '...ssssss...',
    '....ssss....',
    '..cccwwccc..',
    '.ccccwwcccc.',
    '.ccccwwcccc.',
    '.cCccwwccCc.',
    '.scccwwcccs.',
    '.sCccccccCs.',
    '..cccccccc..',
    '..pppppppp..',
    '..ppp..ppp..',
    '..ppp..ppp..',
    '..ppp..ppp..',
    '..ppp..ppp..',
    '..ppp..ppp..',
    '.bbbb..bbbb.',
    '.bbbb..bbbb.',
  ],
  {
    g: '#a7a3a0', s: '#e0b391', k: P.ink, c: P.agencyDk, C: '#164d41', w: '#e8e2d2',
    p: '#2a2a33', b: '#120c0c',
  },
));

/** Characters are drawn at 2×: 48 × 88 screen pixels, feet at `y + 88`. */
export function drawAmara(ctx: Ctx, x: number, y: number, bob = 0): void {
  drawSprite(ctx, AMARA, x, y - bob, { scale: 2 });
}

export function drawEditor(ctx: Ctx, x: number, y: number): void {
  drawSprite(ctx, EDITOR, x, y, { scale: 2 });
}

const COIN = sprite(
  ['..ooo..', '.oyyyo.', 'oyYyyyo', 'oyYyyyo', 'oyyyyyo', '.oyyyo.', '..ooo..'],
  { o: P.brassDk, y: P.brass, Y: P.brassHi },
);

export function drawCoin(ctx: Ctx, x: number, y: number, alpha = 1): void {
  drawSprite(ctx, COIN, x - 3, y - 3, { alpha });
}

// ---------------------------------------------------------------- labels and frame

/** Pixel text on a dark plate, centred on `cx`. */
export function drawLabel(ctx: Ctx, str: string, cx: number, y: number, color: string, scale = 1, alpha = 1): void {
  const w = textWidth(str, scale);
  const x = Math.round(cx - w / 2);
  rect(ctx, x - 3, y - 3, w + 6, 5 * scale + 6, P.ink, 0.82 * alpha);
  text(ctx, str, x, y, color, scale, alpha);
}

/** Film grain and a soft vignette, so every frame feels like a print. */
export function drawScreenFx(ctx: Ctx, time: number, animate: boolean): void {
  for (let i = 0; i < 6; i += 1) {
    rect(ctx, 0, i * 3, W, 3, '#000', 0.18 - i * 0.03);
    rect(ctx, 0, H - (i + 1) * 3, W, 3, '#000', 0.18 - i * 0.03);
    rect(ctx, i * 3, 0, 3, H, '#000', 0.16 - i * 0.025);
    rect(ctx, W - (i + 1) * 3, 0, 3, H, '#000', 0.16 - i * 0.025);
  }
  const r = rng(animate ? Math.floor(time * 12) : 7);
  for (let k = 0; k < 140; k += 1) rect(ctx, r() * W, r() * H, 1, 1, r() < 0.5 ? '#000' : '#fff', 0.08);
}

// ---------------------------------------------------------------- rooms

const ROOM_SEED = 20261220;

/** Amara's darkroom: red safelight, a clothesline of prints, trays on the bench, a timer on the wall. */
export function drawDarkroom(ctx: Ctx): void {
  for (let y = 0; y < H; y += 2) {
    const k = y / H;
    rect(ctx, 0, y, W, 2, k < 0.5 ? P.red1 : P.red0);
  }
  // Safelight and its cone.
  rect(ctx, 46, 8, 30, 12, '#2a0d0e');
  rect(ctx, 50, 18, 22, 4, P.safe);
  glow(ctx, 50, 18, 22, 4, P.safe, 0.22, 4);
  for (let i = 0; i < 12; i += 1) rect(ctx, 50 - i * 5, 22 + i * 14, 22 + i * 10, 14, P.safe, 0.035);
  // Clothesline with hanging prints, tinted by the safelight.
  line(ctx, 0, 34, W, 40, '#4a2224');
  const r = rng(ROOM_SEED);
  for (const x of [20, 96, 440]) {
    const y = 36 + Math.round((x / W) * 6);
    rect(ctx, x, y, 26, 34, '#d79b8e');
    rect(ctx, x + 3, y + 3, 20, 22, '#7a3a34');
    for (let k = 0; k < 5; k += 1) rect(ctx, x + 4 + r() * 16, y + 5 + r() * 18, 3, 2, '#b2675c');
    rect(ctx, x + 11, y - 3, 4, 5, '#6b3a2c');
  }
  // Shelf of chemistry bottles.
  rect(ctx, 360, 96, 110, 4, '#3a1616');
  for (let k = 0; k < 6; k += 1) {
    const h = 12 + Math.floor(r() * 10);
    rect(ctx, 366 + k * 17, 96 - h, 10, h, k % 2 ? '#4a1c12' : '#3a1210');
    rect(ctx, 369 + k * 17, 96 - h - 3, 4, 3, '#24100c');
  }
  // Darkroom timer on the wall.
  drawTimer(ctx, 470 - 34, 124);
  // Bench and trays.
  rect(ctx, 0, 214, W, 56, '#241010');
  rect(ctx, 0, 214, W, 3, '#4a2220');
  for (const x of [150, 252, 354]) {
    rect(ctx, x, 206, 90, 10, '#3a1818');
    rect(ctx, x + 3, 207, 84, 4, '#5a1c1c');
  }
}

function drawTimer(ctx: Ctx, x: number, y: number): void {
  rect(ctx, x - 13, y - 13, 26, 26, '#2a0d0e');
  rect(ctx, x - 11, y - 11, 22, 22, '#d79b8e');
  rect(ctx, x - 1, y - 9, 2, 9, P.ink);
  rect(ctx, x, y - 1, 7, 2, P.ink);
  rect(ctx, x - 3, y - 17, 6, 4, '#6b3a2c');
}

/** The agency's night desk: rain on the window, a neon sign, pinned front pages, lamps and screens. */
export function drawNewsroom(ctx: Ctx, time: number, animate: boolean): void {
  for (let y = 0; y < H; y += 2) rect(ctx, 0, y, W, 2, y < 140 ? P.night1 : P.night0);
  // Window with the city in the rain.
  rect(ctx, 20, 18, 150, 96, '#0a0a12');
  const r = rng(ROOM_SEED + 1);
  for (let k = 0; k < 40; k += 1) {
    const bx = 24 + Math.floor(r() * 142);
    const bh = 20 + Math.floor(r() * 50);
    rect(ctx, bx, 114 - bh, 6, bh, '#151522');
    if (r() < 0.6) rect(ctx, bx + 2, 114 - bh + 4 + Math.floor(r() * (bh - 8)), 2, 2, P.tungsten, 0.7);
  }
  const rain = rng(animate ? Math.floor(time * 10) : 3);
  for (let k = 0; k < 40; k += 1) rect(ctx, 22 + rain() * 146, 20 + rain() * 90, 1, 4, '#8fa3c4', 0.35);
  rect(ctx, 18, 16, 154, 3, P.night2);
  rect(ctx, 18, 112, 154, 4, P.night2);
  rect(ctx, 93, 16, 3, 100, P.night2);
  // Neon sign.
  const flicker = !animate || Math.floor(time * 7) % 23 !== 0;
  neonText(ctx, 'NIGHT DESK', 232, 22, P.coral, flicker, 2);
  // Pinned front pages.
  for (const [x, y] of [[214, 56], [262, 50], [310, 58]] as const) {
    rect(ctx, x, y, 38, 48, P.paperDim);
    rect(ctx, x + 3, y + 4, 32, 5, '#2a2024');
    for (let k = 0; k < 6; k += 1) rect(ctx, x + 3, y + 14 + k * 5, k % 3 === 2 ? 20 : 32, 2, '#8e826e');
    rect(ctx, x + 17, y - 2, 4, 4, P.coral);
  }
  // Wall clock.
  rect(ctx, 400, 40, 34, 34, P.night2);
  rect(ctx, 403, 43, 28, 28, P.paper);
  rect(ctx, 416, 47, 2, 11, P.ink);
  rect(ctx, 417, 56, 9, 2, P.ink);
  // Desk, lamp and screens.
  rect(ctx, 0, 206, W, 64, P.wood);
  rect(ctx, 0, 206, W, 3, P.woodHi);
  rect(ctx, 440, 150, 3, 56, '#3a3036');
  rect(ctx, 428, 144, 26, 8, '#3a3036');
  for (let i = 0; i < 8; i += 1) rect(ctx, 432 - i * 4, 152 + i * 7, 18 + i * 8, 7, P.tungsten, 0.05);
}

/** The archive, years later: shelves of boxes in pale dawn light. */
export function drawArchive(ctx: Ctx): void {
  for (let y = 0; y < H; y += 2) rect(ctx, 0, y, W, 2, y < 120 ? '#1b1620' : '#120f16');
  for (let i = 0; i < 10; i += 1) rect(ctx, 20 + i * 12, 0, 40, H, '#ffb8a0', 0.012 * (10 - i));
  const r = rng(ROOM_SEED + 2);
  for (const shelfY of [70, 130, 190]) {
    rect(ctx, 0, shelfY, 150, 4, '#3a2e36');
    for (let x = 4; x < 146; x += 16) {
      const h = 22 + Math.floor(r() * 18);
      rect(ctx, x, shelfY - h, 14, h, r() < 0.5 ? '#4a3a40' : '#3e3238');
      rect(ctx, x + 3, shelfY - h + 5, 8, 4, P.paperDim, 0.6);
    }
  }
  rect(ctx, 0, 228, W, 42, '#1a1418');
  rect(ctx, 0, 228, W, 2, '#3a2e36');
}

// ---------------------------------------------------------------- props

/** A photo pre-rendered at each scale the comic uses: square pixels, copied with putImageData. */
export interface PhotoArt {
  at(scale: number): ImageData;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * A print of `photo` with a paper border. `develop` fades the image in from blank paper;
 * `safelight` tints it red like everything under a darkroom lamp; rows below `clipY` are not drawn.
 */
export function drawPrint(
  ctx: Ctx,
  photo: PhotoArt,
  x: number,
  y: number,
  scale: number,
  { develop = 1, safelight = 0, border = 4, clipY = H }: { develop?: number; safelight?: number; border?: number; clipY?: number } = {},
): Box {
  const w = 128 * scale;
  const h = 72 * scale;
  const px = Math.round(x);
  const py = Math.round(y);
  const shown = Math.max(0, Math.min(h, clipY - py));
  const frame = Math.max(0, Math.min(h + border * 2, clipY - py + border));
  rect(ctx, px - border + 3, py - border + 4, w + border * 2, frame, '#000', 0.45);
  rect(ctx, px - border, py - border, w + border * 2, frame, P.paper);
  // putImageData ignores alpha and clipping: the dirty rectangle crops, a paper veil "develops".
  if (shown > 0) ctx.putImageData(photo.at(scale), px, py, 0, 0, w, shown);
  if (develop < 1) rect(ctx, px, py, w, shown, P.paper, 1 - develop);
  if (safelight > 0) rect(ctx, px - border, py - border, w + border * 2, frame, P.safe, 0.22 * safelight);
  return { x: px, y: py, w, h };
}

/** A clothes peg holding a print on the line. */
export function drawPeg(ctx: Ctx, x: number, y: number): void {
  rect(ctx, x - 2, y - 6, 5, 10, '#6b3a2c');
  rect(ctx, x - 1, y - 5, 3, 2, '#9a5a3c');
}

type SealLook = 'amara' | 'agency';
const SEAL_COLORS: Record<SealLook, { base: string; hi: string; dk: string }> = {
  amara: { base: P.seal, hi: P.sealHi, dk: P.sealDk },
  agency: { base: P.agency, hi: P.agencyHi, dk: P.agencyDk },
};

/** The new kind of seal: a disc engraved with a lattice (ML-DSA is a lattice signature). */
export function drawLatticeSeal(ctx: Ctx, cx: number, cy: number, r: number, look: SealLook, alpha = 1, shimmer = 0): void {
  const { base, hi, dk } = SEAL_COLORS[look];
  const ox = Math.round(cx);
  const oy = Math.round(cy);
  for (let y = -r; y <= r; y += 1) {
    for (let x = -r; x <= r; x += 1) {
      const d = Math.hypot(x, y);
      if (d > r) continue;
      let color: string = base;
      if (d > r - 1.5) color = dk;
      else if (d > r - 3) color = base;
      else if ((x + y + 99) % 4 === 0 || (x - y + 99) % 4 === 0) color = hi;
      else if (x + y > r * 0.6) color = dk;
      rect(ctx, ox + x, oy + y, 1, 1, color, alpha);
    }
  }
  if (shimmer > 0) rect(ctx, ox - r + Math.round(shimmer * 2 * r), oy - r + 2, 2, 2 * r - 4, P.white, 0.35 * alpha);
}

/** A jagged crack across a seal and into the picture, drawn progressively. */
export function drawCrack(ctx: Ctx, cx: number, cy: number, p: number): void {
  if (p <= 0) return;
  const r = rng(99);
  const points: [number, number][] = [[cx + 10, cy - 10]];
  for (let k = 1; k <= 10; k += 1) points.push([cx + 10 - k * 6 + (r() - 0.5) * 8, cy - 10 + k * 5 + (r() - 0.5) * 6]);
  const shown = Math.max(1, Math.round(p * (points.length - 1)));
  for (let k = 0; k < shown; k += 1) {
    const [x0, y0] = points[k]!;
    const [x1, y1] = points[k + 1]!;
    line(ctx, x0 + 1, y0 + 1, x1 + 1, y1 + 1, P.ink, 2);
    line(ctx, x0, y0, x1, y1, P.crack, 1);
  }
}

/** Old-style red wax seal; `shatter` breaks it into flying chips. */
export function drawOldSeal(ctx: Ctx, cx: number, cy: number, shatter: number): void {
  const r = 13;
  if (shatter <= 0) {
    for (let y = -r; y <= r; y += 1) {
      for (let x = -r; x <= r; x += 1) {
        const d = Math.hypot(x, y) + Math.sin(Math.atan2(y, x) * 7) * 1.2;
        if (d <= r) rect(ctx, cx + x, cy + y, 1, 1, d > r - 2 ? '#7a1414' : '#b52020');
      }
    }
    text(ctx, 'R', cx - 1, cy - 2, '#e86a5a');
    return;
  }
  const chips = rng(5);
  for (let k = 0; k < 14; k += 1) {
    const a = chips() * Math.PI * 2;
    const dist = shatter * (20 + chips() * 40);
    rect(ctx, cx + Math.cos(a) * dist, cy + Math.sin(a) * dist + shatter * shatter * 30, 3, 3, k % 2 ? '#b52020' : '#7a1414', 1 - shatter * 0.6);
  }
}

/** The bell. `swing` in -1..1 tilts it; `ring` 0..1 draws sound waves; `muted` greys it out. */
export function drawBell(ctx: Ctx, cx: number, top: number, { swing = 0, ring = 0, muted = false, scale = 1 } = {}): void {
  const widths = [4, 6, 8, 10, 10, 12, 12, 12, 14, 14, 16, 18, 20, 22];
  const base = muted ? '#6b6470' : P.brass;
  const hi = muted ? '#8e8794' : P.brassHi;
  const dk = muted ? '#3a3540' : P.brassDk;
  const s = scale;
  rect(ctx, cx - s, top - 6 * s, 2 * s, 6 * s, '#3a3036');
  widths.forEach((w, row) => {
    const x = Math.round(cx - (w * s) / 2 + swing * row * 0.5 * s);
    const y = top + row * s;
    rect(ctx, x, y, w * s, s, row === widths.length - 1 ? dk : base);
    rect(ctx, x + s, y, Math.max(1, Math.floor(w / 4)) * s, s, hi);
    rect(ctx, x + (w - 2) * s, y, 2 * s, s, dk);
  });
  rect(ctx, Math.round(cx - 2 * s + swing * 9 * s), top + widths.length * s, 4 * s, 3 * s, dk);
  if (ring > 0) {
    for (let k = 0; k < 3; k += 1) {
      const p = (ring + k / 3) % 1;
      const d = (14 + p * 22) * s;
      const a = (1 - p) * 0.9;
      for (const side of [-1, 1]) {
        line(ctx, cx + side * d, top + 2 * s, cx + side * (d + 4 * s), top + 8 * s, P.brassHi, s);
        rect(ctx, cx + side * (d + 4 * s), top + 8 * s, s, 4 * s, P.brassHi, a);
      }
    }
  }
  if (muted) text(ctx, '...', cx - 5 * s, top - 14 * s, '#8e8794', s);
}

export interface VaultState {
  /** 0 closed .. 1 wide open. */
  open: number;
  sealA: boolean;
  sealB: boolean;
  frost: number;
  coins: number;
}

export const VAULT = { w: 120, h: 96 } as const;

export function vaultSockets(x: number, y: number): { a: [number, number]; b: [number, number] } {
  return { a: [x + 34, y + 42], b: [x + 86, y + 42] };
}

/** The strongbox: two seal slots on the door, a slot on top for the photo. */
export function drawVault(ctx: Ctx, x: number, y: number, s: VaultState, time: number): void {
  const { w, h } = VAULT;
  rect(ctx, x + 4, y + 6, w, h, '#000', 0.45);
  rect(ctx, x, y, w, h, P.steelDk);
  rect(ctx, x + 2, y + 2, w - 4, h - 4, '#0c0a0e');
  // Coins inside, seen when the door opens.
  const r = rng(11);
  for (let k = 0; k < s.coins; k += 1) drawCoin(ctx, x + 22 + r() * (w - 44), y + h - 14 - (k % 3) * 5);
  rect(ctx, x + w / 2 - 20, y - 2, 40, 4, '#0c0a0e'); // photo slot
  const doorW = Math.round((w - 4) * (1 - s.open * 0.85));
  rect(ctx, x + 2, y + 2, doorW, h - 4, P.steel);
  rect(ctx, x + 2, y + 2, doorW, 2, P.steelHi);
  rect(ctx, x + 2 + doorW - 2, y + 2, 2, h - 4, P.steelDk);
  if (s.open < 0.2) {
    for (const [rx, ry] of [[6, 6], [w - 10, 6], [6, h - 10], [w - 10, h - 10]] as const) rect(ctx, x + rx, y + ry, 3, 3, P.steelHi);
    const { a, b } = vaultSockets(x, y);
    for (const [[sx, sy], filled, look] of [[a, s.sealA, 'amara'], [b, s.sealB, 'agency']] as const) {
      rect(ctx, sx - 13, sy - 13, 26, 26, P.steelDk);
      rect(ctx, sx - 11, sy - 11, 22, 22, '#141117');
      if (filled) drawLatticeSeal(ctx, sx, sy, 11, look);
    }
    // Wheel handle.
    const hx = x + w / 2;
    const hy = y + 74;
    rect(ctx, hx - 8, hy - 1, 16, 2, P.steelHi);
    rect(ctx, hx - 1, hy - 8, 2, 16, P.steelHi);
    rect(ctx, hx - 3, hy - 3, 6, 6, P.steelDk);
    text(ctx, 'AMARA', x + 34 - 9, y + 60, P.sealHi, 1, 0.8);
    text(ctx, 'AGENCY', x + 86 - 11, y + 60, P.agencyHi, 1, 0.8);
  }
  if (s.frost > 0) drawFrost(ctx, x, y, w, h, s.frost, time);
}

function drawFrost(ctx: Ctx, x: number, y: number, w: number, h: number, p: number, time: number): void {
  rect(ctx, x - 2, y - 2, w + 4, h + 4, P.frost, 0.42 * p);
  const r = rng(77);
  for (let k = 0; k < 60 * p; k += 1) {
    const fx = x + r() * w;
    const fy = y + r() * h;
    rect(ctx, fx - 2, fy, 5, 1, P.white, 0.8);
    rect(ctx, fx, fy - 2, 1, 5, P.white, 0.8);
  }
  for (let k = 0; k < 10; k += 1) {
    const ix = x + 6 + k * 11;
    rect(ctx, ix, y + h, 3, Math.round(p * (4 + ((k * 7) % 9))), P.frostDk);
  }
  const twinkle = Math.floor(time * 4) % 4;
  rect(ctx, x + 18 + twinkle * 24, y + 14, 2, 2, P.white);
}

/** A rubber-stamp handle pressing down onto (cx, cy); `press` 0 = high above, 1 = touching. */
export function drawStamper(ctx: Ctx, cx: number, cy: number, press: number, look: SealLook): void {
  const lift = (1 - press) * 70;
  const y = cy - 14 - lift;
  const { base, dk } = SEAL_COLORS[look];
  rect(ctx, cx - 4, y - 26, 8, 22, '#6b4a2c');
  rect(ctx, cx - 7, y - 32, 14, 8, '#8a5f3c');
  rect(ctx, cx - 12, y - 4, 24, 6, dk);
  rect(ctx, cx - 11, y + 2, 22, 2, base);
}

/** The quantum machine of the future: stacked brass plates, tubes, a glowing core. */
export function drawQuantumMachine(ctx: Ctx, cx: number, time: number, animate: boolean): void {
  const plates = [[0, 60], [26, 50], [50, 40], [72, 30], [92, 20]] as const;
  rect(ctx, cx - 1, 0, 2, 104, P.brassDk);
  for (const [dy, w] of plates) {
    rect(ctx, cx - w / 2, 6 + dy, w, 5, P.brass);
    rect(ctx, cx - w / 2, 6 + dy, w, 1, P.brassHi);
    rect(ctx, cx - w / 2, 10 + dy, w, 1, P.brassDk);
  }
  for (const off of [-18, -8, 8, 18]) line(ctx, cx + off, 11, cx + off * 0.4, 98, P.brassDk);
  const pulse = animate ? 0.5 + 0.5 * Math.sin(time * 5) : 1;
  glow(ctx, cx - 4, 104, 8, 8, P.quantum, 0.25 * pulse + 0.1, 3);
  rect(ctx, cx - 4, 104, 8, 8, P.quantum);
  rect(ctx, cx - 2, 106, 4, 4, P.white);
}

/** A beam from (x0, y0) growing towards (x1, y1). */
export function drawBeam(ctx: Ctx, x0: number, y0: number, x1: number, y1: number, p: number): void {
  if (p <= 0) return;
  const x = x0 + (x1 - x0) * p;
  const y = y0 + (y1 - y0) * p;
  line(ctx, x0, y0, x, y, P.quantum, 3);
  line(ctx, x0, y0, x, y, P.white, 1);
}

/** Sparks bouncing off a seal that holds. */
export function drawSparks(ctx: Ctx, cx: number, cy: number, p: number): void {
  if (p <= 0 || p >= 1) return;
  const r = rng(31);
  for (let k = 0; k < 10; k += 1) {
    const a = -Math.PI / 2 + (r() - 0.5) * Math.PI * 1.4;
    const d = 6 + p * (14 + r() * 16);
    rect(ctx, cx + Math.cos(a) * d, cy + Math.sin(a) * d, 2, 2, k % 2 ? P.quantum : P.white, 1 - p);
  }
}

/** The title card of the last scene. */
export function drawTitle(ctx: Ctx, alpha: number): void {
  if (alpha <= 0) return;
  const word = 'BELLRELEASE';
  const x = Math.round((W - textWidth(word, 4)) / 2);
  rect(ctx, x - 10, 14, textWidth(word, 4) + 20, 34, P.ink, 0.75 * alpha);
  text(ctx, word, x + 2, 22, P.brassDk, 4, alpha);
  text(ctx, word, x, 20, P.brassHi, 4, alpha);
}

/** Small chapter tag, top left: "4 - YOUR TURN". */
export function drawChapter(ctx: Ctx, label: string): void {
  const w = textWidth(label);
  rect(ctx, 8, 8, w + 10, 13, P.ink, 0.75);
  text(ctx, label, 13, 12, P.paper, 1, 0.9);
}
