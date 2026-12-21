// Every picture in the comic, generated in code: no image files. Textures for the 3D dioramas
// (characters, the front page, Amara's photo, its preview, the encrypted parcel, clocks) and the flat
// overlays drawn on top (labels, rain, grain). Palette: Amara's red darkroom, the agency's amber desk.
import { PHOTO_H, PHOTO_W, type Photo } from '../../../scripts/lib/photo';
import { makeTex, type Rgb, type Tex } from './diorama';
import { GLYPHS, rect, rng, scale2x, sprite, text, textWidth, type Ctx, type Sprite } from './pixel';

export const W = 480;
export const H = 270;

/** 2D overlay colours. */
export const P = {
  ink: '#0b0606',
  paper: '#f2e8d5',
  safe: '#ff4a3a',
  amber: '#ffab3d',
  tungsten: '#ffcf7a',
  brassHi: '#ffe08a',
  match: '#9df0c8',
  crack: '#ff3b3b',
  rain: '#9fb3cc',
} as const;

/** 3D material colours, 0..255. */
export const C = {
  // darkroom
  redWall: [92, 30, 30],
  redFloor: [58, 22, 22],
  bench: [70, 34, 30],
  tray: [40, 40, 44],
  chem: [140, 40, 30],
  safelight: [255, 70, 50],
  // night desk
  deskWall: [96, 78, 66],
  wood: [120, 82, 54],
  woodDark: [78, 52, 36],
  shade: [60, 90, 70],
  bulb: [255, 214, 140],
  screen: [16, 18, 24],
  // shared
  plinth: [46, 30, 26],
  gutter: [242, 232, 213],
  steel: [158, 152, 168],
  steelDark: [70, 66, 78],
  brass: [226, 176, 74],
  gold: [255, 214, 90],
  lampIdle: [90, 90, 96],
  lampAmber: [255, 171, 61],
  lampRed: [255, 74, 58],
  lampGreen: [130, 240, 190],
  key: [255, 224, 138],
  paperStack: [230, 220, 200],
  // pier
  water: [30, 48, 64],
  quay: [96, 94, 104],
  quayTop: [130, 126, 134],
  boat: [255, 106, 26],
  post: [40, 40, 48],
  lampGlow: [255, 200, 120],
} as const satisfies Record<string, Rgb>;

// ---------------------------------------------------------------- texture helpers

const hex = (h: string): Rgb => {
  const n = Number.parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

export function fill(t: Tex, x: number, y: number, w: number, h: number, c: Rgb, a = 255): void {
  for (let yy = Math.max(0, y); yy < Math.min(t.h, y + h); yy += 1) {
    for (let xx = Math.max(0, x); xx < Math.min(t.w, x + w); xx += 1) {
      const i = (yy * t.w + xx) * 4;
      t.data[i] = c[0];
      t.data[i + 1] = c[1];
      t.data[i + 2] = c[2];
      t.data[i + 3] = a;
    }
  }
}

/** Pixel-font text into a texture (same 3×5 font as the overlays). */
export function texText(t: Tex, str: string, x: number, y: number, c: Rgb, scale = 1): number {
  const upper = str.toUpperCase().replace(/[’‘]/g, "'");
  for (let i = 0; i < upper.length; i += 1) {
    const glyph = GLYPHS[upper[i] ?? ' '] ?? GLYPHS['?']!;
    for (let p = 0; p < 15; p += 1) {
      if (glyph[p] === '1') fill(t, x + (i * 4 + (p % 3)) * scale, y + Math.floor(p / 3) * scale, scale, scale, c);
    }
  }
  return textWidth(upper, scale);
}

export function spriteTex(s: Sprite): Tex {
  const t = makeTex(s.w, s.h);
  s.rows.forEach((row, y) => {
    for (let x = 0; x < s.w; x += 1) {
      const color = s.palette[row[x]!];
      if (color) fill(t, x, y, 1, 1, hex(color));
    }
  });
  return t;
}

export function photoTex(photo: Photo): Tex {
  const t = makeTex(photo.width, photo.height);
  for (let p = 0; p < photo.width * photo.height; p += 1) {
    t.data.set([photo.rgb[p * 3]!, photo.rgb[p * 3 + 1]!, photo.rgb[p * 3 + 2]!, 255], p * 4);
  }
  return t;
}

/** The public preview: every 2×2 block of the photo averaged, as the prototype's proof states it. */
export function previewTex(photo: Photo): Tex {
  const w = PHOTO_W / 2;
  const h = PHOTO_H / 2;
  const t = makeTex(w, h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const sum = [0, 0, 0];
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
        const i = ((y * 2 + dy) * PHOTO_W + x * 2 + dx) * 3;
        for (let k = 0; k < 3; k += 1) sum[k]! += photo.rgb[i + k]!;
      }
      t.data.set([sum[0]! / 4, sum[1]! / 4, sum[2]! / 4, 255], (y * w + x) * 4);
    }
  }
  return t;
}

/** The encrypted original: as many pixels as the photo, none of its picture. */
export function cipherTex(seed = 7): Tex {
  const t = makeTex(PHOTO_W, PHOTO_H);
  const r = rng(seed);
  for (let p = 0; p < PHOTO_W * PHOTO_H; p += 1) {
    const v = r();
    const c: Rgb = v < 0.33 ? [120 + r() * 100, 30, 40] : v < 0.66 ? [40, 30 + r() * 60, 50] : [200 + r() * 55, 150 + r() * 60, 60];
    t.data.set([c[0], c[1], c[2], 255], p * 4);
  }
  return t;
}

/** The parcel clearing row by row: decrypted rows from `photo`, the rest still noise. */
export function decryptingTex(photo: Tex, cipher: Tex, p: number, out: Tex): Tex {
  const rows = Math.round(p * photo.h);
  out.data.set(cipher.data);
  out.data.set(photo.data.subarray(0, rows * photo.w * 4), 0);
  if (rows > 0 && rows < photo.h) fill(out, 0, rows, photo.w, 1, [255, 240, 200]);
  return out;
}

// ---------------------------------------------------------------- the front page

const PAGE_W = 104;
const PAGE_H = 136;
const HOLE = { x: 8, y: 42, w: 88, h: 50 } as const;
export const PAGE_ASPECT = PAGE_W / PAGE_H;

/** The Harbour Post's dawn edition: `photo` null leaves the hole blank. */
export function pageTex(photo: Tex | null): Tex {
  const t = makeTex(PAGE_W, PAGE_H);
  const ink: Rgb = [34, 26, 24];
  const grey: Rgb = [150, 140, 126];
  fill(t, 0, 0, PAGE_W, PAGE_H, [238, 228, 208]);
  texText(t, 'HARBOUR POST', 5, 5, ink, 2);
  fill(t, 4, 17, PAGE_W - 8, 1, ink);
  texText(t, 'DAWN EDITION', 5, 20, grey);
  fill(t, 4, 26, PAGE_W - 8, 1, ink);
  texText(t, 'PIER RESCUE', 5, 30, ink, 2);
  if (photo) {
    for (let y = 0; y < HOLE.h; y += 1) {
      for (let x = 0; x < HOLE.w; x += 1) {
        const i = (Math.floor((y * photo.h) / HOLE.h) * photo.w + Math.floor((x * photo.w) / HOLE.w)) * 4;
        fill(t, HOLE.x + x, HOLE.y + y, 1, 1, [photo.data[i]!, photo.data[i + 1]!, photo.data[i + 2]!]);
      }
    }
    texText(t, 'PHOTO: AMARA', HOLE.x, HOLE.y + HOLE.h + 3, ink);
  } else {
    fill(t, HOLE.x, HOLE.y, HOLE.w, HOLE.h, [255, 255, 255]);
    for (let x = HOLE.x; x < HOLE.x + HOLE.w; x += 4) {
      fill(t, x, HOLE.y, 2, 1, [210, 200, 186]);
      fill(t, x, HOLE.y + HOLE.h - 1, 2, 1, [210, 200, 186]);
    }
  }
  for (let col = 0; col < 3; col += 1) {
    for (let k = 0; k < 7; k += 1) {
      const w = k === 6 ? 14 : 28;
      fill(t, 5 + col * 32, 103 + k * 4, w, 2, grey);
    }
  }
  return t;
}

// ---------------------------------------------------------------- characters

const AMARA_PALETTE = {
  h: '#1a0f0c', s: '#7a4a32', S: '#5c3524', k: P.ink, j: '#5d7040', J: '#3b4a28',
  t: '#b0563a', c: '#222226', L: '#8fb3c8', p: '#2a2430', b: '#120c0c',
};

const AMARA = scale2x(sprite(
  [
    '....hhhh....', '...hhhhhh...', '..hhhhhhhh..', '..hhsssshh..', '..hsksskhh..', '...ssssss...',
    '....sSSs....', '..jjjtjjjj..', '.jjjjjtjjjj.', '.jjjjcctjjj.', '.jjjcLLcjjj.', '.sjjjccjjjs.',
    '.sJjjjjjjJs.', '..JjjjjjjJ..', '..pppppppp..', '..ppp..ppp..', '..ppp..ppp..', '..ppp..ppp..',
    '..ppp..ppp..', '..ppp..ppp..', '.bbbb..bbbb.', '.bbbb..bbbb.',
  ],
  AMARA_PALETTE,
));

const AMARA_BACK = scale2x(sprite(
  [
    '....hhhh....', '...hhhhhh...', '..hhhhhhhh..', '..hhhhhhhh..', '..hhhhhhhh..', '...hhhhhh...',
    '....hSSh....', '..jjjjjjjj..', '.jjjjjjjjjj.', '.jjJjjjjJjj.', '.jjjjjjjjjj.', '.sjjjjjjjjs.',
    '.sJjjjjjjJs.', '..JjjjjjjJ..', '..pppppppp..', '..ppp..ppp..', '..ppp..ppp..', '..ppp..ppp..',
    '..ppp..ppp..', '..ppp..ppp..', '.bbbb..bbbb.', '.bbbb..bbbb.',
  ],
  AMARA_PALETTE,
));

const EDITOR = scale2x(sprite(
  [
    '....gggg....', '...gggggg...', '..gggggggg..', '..gssssssg..', '..skkskkss..', '...ssssss...',
    '....ssss....', '..cccwwccc..', '.ccccwwcccc.', '.ccccwwcccc.', '.cCccwwccCc.', '.scccwwcccs.',
    '.sCccccccCs.', '..cccccccc..', '..pppppppp..', '..ppp..ppp..', '..ppp..ppp..', '..ppp..ppp..',
    '..ppp..ppp..', '..ppp..ppp..', '.bbbb..bbbb.', '.bbbb..bbbb.',
  ],
  { g: '#a7a3a0', s: '#e0b391', k: P.ink, c: '#7a4e2c', C: '#5a3820', w: '#e8e2d2', p: '#2a2a33', b: '#120c0c' },
));

const RESCUER = sprite(
  ['..yy....', '.yyyy...', '.ffff..r', '.ffff.r.', 'rrrrrr..', 'rwwwwr..', 'rrrrrr..', 'rrrrrr..'],
  { y: '#ffd400', f: '#b07850', r: '#ff3b1f', w: '#e8f0f0' },
);

const RESIDENT = sprite(
  ['..hh..', '.ffff.', '.ffff.', 'bbbbb.', 'fbbbbb', '.bbbbb', '.dddd.', '.d..d.'],
  { h: '#2a1c16', f: '#c28a64', b: '#3b5ba8', d: '#23232a' },
);

export const SPRITES = {
  amara: spriteTex(AMARA),
  amaraBack: spriteTex(AMARA_BACK),
  editor: spriteTex(EDITOR),
  rescuer: spriteTex(RESCUER),
  resident: spriteTex(RESIDENT),
};

// ---------------------------------------------------------------- set dressing

/** Floor planks for the desk, tiles for the darkroom. */
export function planksTex(): Tex {
  const t = makeTex(32, 32);
  const r = rng(3);
  for (let row = 0; row < 4; row += 1) {
    const base = 150 + r() * 30;
    fill(t, 0, row * 8, 32, 8, [base, base * 0.68, base * 0.45]);
    fill(t, 0, row * 8 + 7, 32, 1, [70, 46, 30]);
    fill(t, Math.floor(r() * 30), row * 8, 1, 7, [80, 54, 34]);
  }
  return t;
}

export function tilesTex(): Tex {
  const t = makeTex(16, 16);
  fill(t, 0, 0, 16, 16, [120, 60, 56]);
  fill(t, 0, 0, 8, 8, [96, 44, 42]);
  fill(t, 8, 8, 8, 8, [96, 44, 42]);
  return t;
}

/** The city through the desk window, lit windows in the rain. */
export function cityTex(): Tex {
  const t = makeTex(48, 32);
  fill(t, 0, 0, 48, 32, [12, 14, 26]);
  const r = rng(11);
  let x = 0;
  while (x < 48) {
    const w = 5 + Math.floor(r() * 6);
    const top = 8 + Math.floor(r() * 14);
    fill(t, x, top, w, 32 - top, [24, 26, 40]);
    for (let wy = top + 2; wy < 30; wy += 3) for (let wx = x + 1; wx < x + w - 1; wx += 2) if (r() < 0.3) fill(t, wx, wy, 1, 1, [255, 200, 120]);
    x += w + 1;
  }
  return t;
}

export function skylineTex(): Tex {
  const t = makeTex(128, 40);
  for (let y = 0; y < 40; y += 1) fill(t, 0, y, 128, 1, [10 + y * 0.6, 14 + y * 0.6, 30 + y * 0.4]);
  const r = rng(0xa3a7a);
  let x = 0;
  while (x < 128) {
    const w = 7 + Math.floor(r() * 10);
    const top = 12 + Math.floor(r() * 16);
    fill(t, x, top, w, 40 - top, [18, 21, 33]);
    for (let wy = top + 3; wy < 37; wy += 4) for (let wx = x + 2; wx < x + w - 2; wx += 3) if (r() < 0.28) fill(t, wx, wy, 1, 2, [255, 209, 138]);
    x += w + (r() < 0.3 ? 2 : 0);
  }
  return t;
}

export function neonTex(): Tex {
  const t = makeTex(44, 9);
  texText(t, 'NIGHT DESK', 2, 2, [255, 140, 110]);
  return t;
}

export function safeFrontTex(): Tex {
  const t = makeTex(24, 16);
  fill(t, 0, 0, 24, 16, [118, 114, 128]);
  fill(t, 1, 1, 22, 14, [96, 92, 106]);
  fill(t, 9, 5, 6, 6, [60, 56, 66]);
  fill(t, 11, 4, 2, 8, [176, 170, 186]);
  fill(t, 8, 7, 8, 2, [176, 170, 186]);
  return t;
}

/**
 * A round wall clock as a texture: `hand` 0..1 runs once around, `mark` draws the deadline in red,
 * `window` an amber arc of reserved time from `mark` onwards.
 */
export function clockTex(hand: number, opts: { face: Rgb; mark?: number; window?: number } = { face: [242, 232, 213] }, out = makeTex(24, 24)): Tex {
  out.data.fill(0);
  const c = 11.5;
  for (let y = 0; y < 24; y += 1) {
    for (let x = 0; x < 24; x += 1) {
      const dx = x - c;
      const dy = y - c;
      const d = Math.hypot(dx, dy);
      if (d > 11.8) continue;
      let col: Rgb = d > 10.4 ? [40, 30, 30] : opts.face;
      const a = (Math.atan2(dx, -dy) / (Math.PI * 2) + 1) % 1;
      if (d <= 10.4 && d > 6) {
        if (opts.mark !== undefined && opts.window && a >= opts.mark && a <= opts.mark + opts.window) col = [255, 171, 61];
        if (opts.mark !== undefined && Math.abs(a - opts.mark) < 0.018) col = [220, 30, 30];
      }
      fill(out, x, y, 1, 1, col);
    }
  }
  const ang = hand * Math.PI * 2;
  for (let k = 0; k < 9; k += 1) fill(out, Math.round(c + Math.sin(ang) * k), Math.round(c - Math.cos(ang) * k), 1, 1, [20, 14, 14]);
  fill(out, 11, 11, 2, 2, [20, 14, 14]);
  return out;
}

// ---------------------------------------------------------------- 2D overlays

/** Pixel text on a dark plate, centred on `cx`. */
export function drawLabel(ctx: Ctx, str: string, cx: number, y: number, color: string, scale = 1, alpha = 1): void {
  const w = textWidth(str, scale);
  const x = Math.round(cx - w / 2);
  rect(ctx, x - 3, y - 3, w + 6, 5 * scale + 6, P.ink, 0.82 * alpha);
  text(ctx, str, x, y, color, scale, alpha);
}

/** Rain streaks over the whole frame. */
export function drawRain(ctx: Ctx, time: number, animate: boolean, alpha = 0.35, box = { x: 0, y: 0, w: W, h: H }): void {
  const r = rng(animate ? Math.floor(time * 12) : 3);
  ctx.fillStyle = P.rain;
  ctx.globalAlpha = alpha;
  for (let k = 0; k < 90; k += 1) {
    const x = box.x + r() * box.w;
    const y = box.y + r() * box.h;
    ctx.fillRect(Math.round(x), Math.round(y), 1, 4);
  }
  ctx.globalAlpha = 1;
}

/** Film grain and a vignette, so every frame feels like a printed panel. */
export function drawScreenFx(ctx: Ctx, time: number, animate: boolean): void {
  for (let i = 0; i < 6; i += 1) {
    rect(ctx, 0, i * 3, W, 3, '#000', 0.16 - i * 0.025);
    rect(ctx, 0, H - (i + 1) * 3, W, 3, '#000', 0.16 - i * 0.025);
    rect(ctx, i * 3, 0, 3, H, '#000', 0.14 - i * 0.022);
    rect(ctx, W - (i + 1) * 3, 0, 3, H, '#000', 0.14 - i * 0.022);
  }
  const r = rng(animate ? Math.floor(time * 12) : 7);
  for (let k = 0; k < 120; k += 1) rect(ctx, r() * W, r() * H, 1, 1, r() < 0.5 ? '#000' : '#fff', 0.07);
}

/** Small chapter tag, top left. */
export function drawChapter(ctx: Ctx, label: string): void {
  const w = textWidth(label);
  rect(ctx, 8, 8, w + 10, 13, P.ink, 0.75);
  text(ctx, label, 13, 12, P.paper, 1, 0.9);
}

/** A dotted beam between two screen points, drawn up to `p`. */
export function drawBeam(ctx: Ctx, x0: number, y0: number, x1: number, y1: number, p: number, color: string): void {
  if (p <= 0) return;
  const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 3);
  for (let k = 0; k <= steps * Math.min(1, p); k += 1) {
    const t = k / steps;
    rect(ctx, x0 + (x1 - x0) * t - 1, y0 + (y1 - y0) * t - 1, 2, 2, color, 0.9);
  }
}
