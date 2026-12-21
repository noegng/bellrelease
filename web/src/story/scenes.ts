// The nine panels of "Hold the front page", rendered as 3D dioramas: a dollhouse cut open on Amara's red
// darkroom and the agency's amber night desk, a steel strongbox built into the wall between them, and
// the flooded pier of the flashback. `t` is the time since the scene started; with reduced motion
// every scene and every move jumps to its final frame.
import type { Photo } from '../../../scripts/lib/photo';
import {
  C,
  H,
  P,
  SPRITES,
  W,
  cipherTex,
  cityTex,
  clockTex,
  decryptingTex,
  drawBeam,
  drawChapter,
  drawLabel,
  drawRain,
  drawScreenFx,
  neonTex,
  pageTex,
  photoTex,
  planksTex,
  previewTex,
  safeFrontTex,
  skylineTex,
  tilesTex,
} from './art';
import { Diorama, makeTex, type Camera, type Material, type Rgb, type Tex, type V3 } from './diorama';
import { easeInOut, lerp, rect, seg, type Ctx } from './pixel';
import { SCENES, type ActKey, type Speaker } from './script';

export interface FrameState {
  scene: number;
  t: number;
  time: number;
  animate: boolean;
  /** Scene time at which the reader made each move. */
  acts: Partial<Record<ActKey, number>>;
}

export interface FrameOut {
  /** Where each speaker's head is on the canvas, for the speech bubbles. */
  anchors: Partial<Record<Speaker, { x: number; y: number }>>;
}

export interface Assets {
  photo: Tex;
  preview: Tex;
  cipher: Tex;
  decrypt: Tex;
  blankPage: Tex;
  printedPage: Tex;
  planks: Tex;
  tiles: Tex;
  city: Tex;
  skyline: Tex;
  neon: Tex;
  safeFront: Tex;
  timer: Tex;
  clock: Tex;
}

export function makeAssets(photo: Photo): Assets {
  const p = photoTex(photo);
  return {
    photo: p,
    preview: previewTex(photo),
    cipher: cipherTex(),
    decrypt: makeTex(p.w, p.h),
    blankPage: pageTex(null),
    printedPage: pageTex(p),
    planks: planksTex(),
    tiles: tilesTex(),
    city: cityTex(),
    skyline: skylineTex(),
    neon: neonTex(),
    safeFront: safeFrontTex(),
    timer: makeTex(24, 24),
    clock: makeTex(24, 24),
  };
}

// ---------------------------------------------------------------- helpers

const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const lerp3 = (a: V3, b: V3, p: number): V3 => [lerp(a[0], b[0], p), lerp(a[1], b[1], p), lerp(a[2], b[2], p)];
const camLerp = (a: Camera, b: Camera, p: number): Camera => ({ eye: lerp3(a.eye, b.eye, p), target: lerp3(a.target, b.target, p), fov: lerp(a.fov, b.fov, p) });

/** Seconds since the reader made `key`, or -1 before; reduced motion jumps far ahead. */
function since(f: FrameState, key: ActKey): number {
  const at = f.acts[key];
  if (at === undefined) return -1;
  return f.animate ? f.t - at : 1e3;
}

const blink = (f: FrameState, hz = 2): boolean => !f.animate || Math.floor(f.time * hz) % 2 === 0;
const flat = (color: Rgb, emissive = false): Material => ({ color, emissive });

// ---------------------------------------------------------------- the dollhouse

const AMARA_FEET: V3 = [-4.6, 0.1, -0.6];
const EDITOR_FEET: V3 = [5.6, 0.1, -1.2];
const HEAD: V3 = [0, 2.25, 0];
const AMARA_HAND: V3 = add(AMARA_FEET, [0.55, 1.05, 0.2]);
const PARCEL_ON_DESK: V3 = [3.9, 1.3, -2.6];
// The strongbox juts out of the wall's cut edge, half in each room, facing the reader.
const SAFE = { x: -1.5, y: 1.5, z: 1.3, w: 3.0, h: 1.4, d: 1.7 } as const;
const SAFE_LEFT: V3 = [SAFE.x - 0.05, SAFE.y + 0.65, SAFE.z + 0.7];
const SAFE_RIGHT: V3 = [SAFE.x + SAFE.w + 0.05, SAFE.y + 0.65, SAFE.z + 0.7];
const SAFE_TOP_RIGHT: V3 = [1.0, SAFE.y + SAFE.h, SAFE.z + 0.8];
const MONITOR: V3 = [3.1, 1.78, -2.78];
const PAGE = { x: 7.5, z: 0.05, w: 1.15, d: 1.5, y: 1.12 } as const;

interface House {
  page: Tex;
  screen: Tex | null;
  screenBorder?: Rgb;
  leftLamp: Rgb;
  rightLamp: Rgb;
  padlock: boolean;
  /** Parcel position, if it is in the picture; `open` lifts its lid. */
  parcel?: { at: V3; tex: Tex; open?: number };
  key?: V3;
  coins: V3[];
  timer: { hand: number; mark?: number; window?: number };
  clock: number;
  lever: number;
  stacks: number;
  amara?: false;
}

function dollhouse(r: Diorama, a: Assets, h: House): void {
  r.clear([20, 12, 14], [8, 5, 7]);
  r.fog = null;
  r.ambient = [0.16, 0.13, 0.13];
  r.lights = [
    { pos: [-7.5, 4.0, -2.8], color: [1.6, 0.28, 0.2], range: 5, clipX: [-11, -0.45] },
    { pos: [-3, 2.6, 1.6], color: [0.7, 0.14, 0.1], range: 4, clipX: [-11, -0.45] },
    { pos: [2.0, 2.4, -2.0], color: [1.5, 1.0, 0.5], range: 3.5, clipX: [0.45, 11] },
    { pos: [8.05, 3.1, 0.75], color: [1.5, 1.15, 0.7], range: 2.6, clipX: [0.45, 11] },
    { pos: [3, 3.6, -3.6], color: [0.15, 0.22, 0.45], range: 3, clipX: [0.45, 11] },
    // The diorama's own spotlight from the front, for both rooms and the wall.
    { pos: [0, 7, 10], color: [0.5, 0.44, 0.4], range: 9 },
  ];

  // Plinth, floors, walls.
  r.box([-11, -0.8, -4.6], [22, 0.8, 7.2], flat(C.plinth));
  r.box([-10.6, 0, -4.4], [10.15, 0.1, 6.8], { tex: a.tiles }, { front: flat(C.redFloor) });
  r.box([0.45, 0, -4.4], [10.15, 0.1, 6.8], { tex: a.planks }, { front: flat(C.woodDark) });
  r.box([-10.6, 0, -4.4], [10.15, 6, 0.2], flat(C.redWall));
  r.box([0.45, 0, -4.4], [10.15, 6, 0.2], flat(C.deskWall));
  r.box([-10.8, 0, -4.4], [0.2, 6, 6.8], flat(C.redWall));
  r.box([10.6, 0, -4.4], [0.2, 6, 6.8], flat(C.deskWall));
  // The shared wall: its cut edge reads as the gutter of a double page.
  r.box([-0.45, -0.8, -4.6], [0.9, 6.8, 7.25], flat(C.redWall), { front: flat(C.gutter, true), top: flat(C.gutter, true), right: flat(C.deskWall) });

  // The strongbox through the wall, a lamp and a slot on each side.
  r.box([SAFE.x, SAFE.y, SAFE.z], [SAFE.w, SAFE.h, SAFE.d], flat(C.steel), { front: { tex: a.safeFront }, left: { tex: a.safeFront }, right: { tex: a.safeFront } });
  r.box([SAFE.x, SAFE.y - 0.12, SAFE.z - 0.1], [SAFE.w, 0.12, SAFE.d + 0.2], flat(C.steelDark));
  r.box([SAFE.x + 0.15, SAFE.y + SAFE.h, SAFE.z + 0.9], [0.45, 0.24, 0.5], flat(h.leftLamp, true));
  r.box([SAFE.x + SAFE.w - 0.6, SAFE.y + SAFE.h, SAFE.z + 0.9], [0.45, 0.24, 0.5], flat(h.rightLamp, true));
  if (h.padlock) {
    r.box([SAFE.x - 0.3, SAFE.y + 0.3, SAFE.z + 0.5], [0.3, 0.4, 0.4], flat(C.brass));
    r.box([SAFE.x - 0.25, SAFE.y + 0.7, SAFE.z + 0.6], [0.2, 0.18, 0.2], flat(C.steelDark));
  }
  // Refund lever on the agency's side.
  const lever = 0.35 - h.lever * 0.35;
  r.box([SAFE.x + SAFE.w, SAFE.y + 0.25 + lever, SAFE.z + 1.0], [0.4, 0.1, 0.1], flat(C.steelDark));
  r.box([SAFE.x + SAFE.w + 0.35, SAFE.y + 0.15 + lever, SAFE.z + 0.95], [0.15, 0.25, 0.2], flat(C.lampRed));

  // ------------------------------------------ darkroom
  r.wallCard(-8.1, 4.25, 1.2, 0.45, -4.19, flat(C.safelight, true));
  r.box([-10.4, 0, -4.2], [4.6, 1.4, 1.4], flat(C.bench));
  r.box([-6.1, 1.4, -3.5], [0.5, 0.18, 0.3], flat(C.post));
  for (const x of [-10.1, -8.6, -7.1]) {
    r.box([x, 1.4, -3.9], [1.3, 0.14, 0.9], flat(C.tray));
    r.floorCard(x + 0.1, -3.8, 1.1, 0.7, 1.55, flat(C.chem));
  }
  // Enlarger.
  r.box([-3.8, 0, -4.1], [0.9, 1.1, 0.9], flat(C.bench));
  r.box([-3.45, 1.1, -3.85], [0.15, 2.0, 0.15], flat(C.steelDark));
  r.box([-3.7, 2.6, -3.95], [0.7, 0.6, 0.6], flat(C.steelDark));
  // Clothesline with prints: Amara's photo among them.
  r.box([-10.4, 4.2, -2.4], [9.7, 0.04, 0.04], flat(C.post));
  r.wallCard(-9.9, 3.55, 1.0, 0.62, -2.38, { color: [220, 200, 190], twoSided: true });
  r.wallCard(-8.5, 3.5, 1.2, 0.68, -2.38, { tex: a.photo, twoSided: true });
  r.wallCard(-6.9, 3.6, 0.9, 0.55, -2.38, { color: [210, 190, 180], twoSided: true });
  // The deadline timer.
  clockTex(h.timer.hand, { face: [236, 200, 190], ...(h.timer.mark === undefined ? {} : { mark: h.timer.mark }), ...(h.timer.window ? { window: h.timer.window } : {}) }, a.timer);
  r.wallCard(-2.4, 2.7, 1.0, 1.0, -4.19, { tex: a.timer });
  if (h.amara !== false) r.billboard(AMARA_FEET, 1.1, 2.0, { tex: SPRITES.amara });

  // ------------------------------------------ night desk
  r.wallCard(1.4, 2.4, 3.0, 2.0, -4.19, { tex: a.city, emissive: true });
  r.box([1.3, 2.3, -4.2], [3.2, 0.12, 0.15], flat(C.woodDark));
  r.box([2.85, 2.3, -4.2], [0.1, 2.2, 0.12], flat(C.woodDark));
  r.wallCard(5.0, 4.75, 2.6, 0.53, -4.19, { tex: a.neon, emissive: true });
  clockTex(h.clock, { face: [242, 232, 213], mark: 0 }, a.clock);
  r.wallCard(8.2, 3.2, 1.0, 1.0, -4.19, { tex: a.clock });
  // Desk, lamp, screen.
  r.box([1.6, 0, -3.0], [3.4, 1.3, 1.2], flat(C.wood));
  r.box([1.75, 1.3, -2.7], [0.4, 0.08, 0.4], flat(C.steelDark));
  r.box([1.9, 1.38, -2.55], [0.08, 0.8, 0.08], flat(C.steelDark));
  r.box([1.7, 2.1, -2.7], [0.6, 0.3, 0.55], flat(C.shade), { bottom: flat(C.bulb, true) });
  r.box([2.4, 1.3, -2.95], [1.4, 0.95, 0.15], flat(C.screen));
  if (h.screen) {
    if (h.screenBorder) r.wallCard(2.44, 1.35, 1.32, 0.86, -2.795, flat(h.screenBorder, true));
    r.wallCard(2.48, 1.38, 1.24, 0.78, -2.79, { tex: h.screen, emissive: true });
  }
  if (h.parcel) {
    const [x, y, z] = h.parcel.at;
    const lift = (h.parcel.open ?? 0) * 0.5;
    r.box([x, y, z], [0.7, 0.42, 0.5], { tex: h.parcel.tex }, { top: lift > 0 ? { tex: h.parcel.tex, emissive: true } : { tex: h.parcel.tex } });
    if (lift > 0) r.box([x - 0.05, y + 0.42 + lift, z - 0.05], [0.8, 0.06, 0.6], flat(C.steelDark));
  }
  // Layout table under its own hanging lamp, and the front page.
  r.box([8.05, 3.6, 0.75], [0.04, 2.4, 0.04], flat(C.post));
  r.box([7.75, 3.3, 0.45], [0.6, 0.3, 0.6], flat(C.shade), { bottom: flat(C.bulb, true) });
  r.box([6.8, 0, -0.3], [3.0, 1.1, 2.2], flat(C.woodDark));
  // The page glows under its lamp, so the blank hole reads as blank.
  r.floorCard(PAGE.x, PAGE.z, PAGE.w, PAGE.d, PAGE.y, { tex: h.page, emissive: true });
  for (let k = 0; k < h.stacks; k += 1) r.box([8.95, 1.1 + k * 0.09, 0.2 + (k % 2) * 0.03], [0.7, 0.08, 1.0], flat(C.paperStack));
  r.billboard(EDITOR_FEET, 1.1, 2.0, { tex: SPRITES.editor });

  for (const c of h.coins) r.box([c[0] - 0.17, c[1] - 0.06, c[2] - 0.17], [0.34, 0.12, 0.34], flat(C.gold, true));
  if (h.key) r.box([h.key[0] - 0.1, h.key[1] - 0.1, h.key[2] - 0.1], [0.2, 0.2, 0.2], flat(C.key, true));
}

/** A soft glow around a screen point: the key, the lamps. */
function halo(ctx: Ctx, at: { x: number; y: number } | null, color: string, size: number, alpha: number): void {
  if (!at) return;
  for (let i = 3; i >= 1; i -= 1) rect(ctx, at.x - size * i, at.y - size * i, size * i * 2, size * i * 2, color, alpha / i);
}

function anchorsFor(r: Diorama, who: Speaker[]): FrameOut['anchors'] {
  const out: FrameOut['anchors'] = {};
  for (const w of who) {
    const p = r.project(add(w === 'amara' ? AMARA_FEET : EDITOR_FEET, HEAD));
    if (p) out[w] = { x: p.x, y: p.y };
  }
  return out;
}

// ---------------------------------------------------------------- cameras

const PAGE_CLOSE: Camera = { eye: [8.05, 3.9, 2.9], target: [8.08, 1.1, 0.85], fov: 42 };
const PAGE_WIDE: Camera = { eye: [9.0, 4.4, 8.6], target: [5.0, 1.9, -1.3], fov: 48 };
const HOUSE: Camera = { eye: [0, 5.0, 16], target: [0, 2.2, -1], fov: 40 };
const STANDOFF: Camera = { eye: [0, 4.8, 9.6], target: [0, 1.9, -1.6], fov: 48 };
const DESK: Camera = { eye: [7.8, 3.6, 6.2], target: [2.2, 1.9, -1.0], fov: 50 };
const ROOM: Camera = { eye: [-7.8, 3.6, 6.2], target: [-2.2, 2.1, -1.0], fov: 50 };

const baseHouse = (a: Assets): House => ({
  page: a.blankPage,
  screen: null,
  leftLamp: C.lampIdle,
  rightLamp: C.lampIdle,
  padlock: false,
  coins: [],
  timer: { hand: 0.4 },
  clock: 0.9,
  lever: 0,
  stacks: 0,
});

// ---------------------------------------------------------------- the panels

type Draw = (ctx: Ctx, r: Diorama, image: ImageData, a: Assets, f: FrameState) => FrameOut;

const frontPage: Draw = (ctx, r, image, a, f) => {
  const pull = easeInOut(seg(f.t, 2.0, 5.2));
  r.setCamera(camLerp(PAGE_CLOSE, PAGE_WIDE, pull));
  dollhouse(r, a, { ...baseHouse(a), clock: lerp(0.9, 0.93, seg(f.t, 0, 6)), timer: { hand: 0.3 } });
  ctx.putImageData(image, 0, 0);
  if (f.t < 2 && blink(f)) {
    const hole = r.project([PAGE.x + PAGE.w / 2, PAGE.y, PAGE.z + PAGE.d * 0.5]);
    if (hole) drawLabel(ctx, 'NO PHOTO', hole.x, hole.y - 3, P.crack);
  }
  return { anchors: anchorsFor(r, ['editor']) };
};

const flashback: Draw = (ctx, r, image, a, f) => {
  const shot = 2.6;
  if (f.t >= shot + 0.15) {
    // The frame freezes into Amara's real photo, inside the viewfinder.
    rect(ctx, 0, 0, W, H, '#000');
    const scale = 3;
    const img = photoImage(a.photo, scale);
    ctx.putImageData(img, 48, 27);
    const white = '#f6f2ea';
    for (const [x, y, sx, sy] of [[60, 38, 1, 1], [420, 38, -1, 1], [60, 232, 1, -1], [420, 232, -1, -1]] as const) {
      rect(ctx, sx > 0 ? x : x - 16, y, 16, 2, white);
      rect(ctx, x, sy > 0 ? y : y - 16, 2, 16, white);
    }
    rect(ctx, 0, 0, W, H, '#fff', 1 - seg(f.t, shot + 0.15, shot + 0.8));
    if (f.t > shot + 1) drawLabel(ctx, 'ONE FRAME', W / 2, 244, P.paper, 1, seg(f.t, shot + 1, shot + 1.3));
    return { anchors: {} };
  }
  const p = easeInOut(seg(f.t, 0, shot));
  r.setCamera(camLerp({ eye: [3.4, 3.0, 10.5], target: [0.6, 1.0, -2.2], fov: 44 }, { eye: [0.6, 2.0, 7.6], target: [-0.1, 0.85, -2.2], fov: 36 }, p));
  pier(r, a, f);
  ctx.putImageData(image, 0, 0);
  drawRain(ctx, f.time, f.animate, 0.4);
  if (f.t > shot - 0.05) rect(ctx, 0, 0, W, H, '#fff', 0.95);
  const head = r.project([-0.6, 1.5, -1.0]);
  return { anchors: head ? { rescuer: { x: head.x, y: head.y } } : {} };
};

let insetImage: ImageData | null = null;
const insetFor = (): ImageData => (insetImage ??= new ImageData(128, 72));

let photoCache: { scale: number; img: ImageData; src: Tex } | null = null;
function photoImage(tex: Tex, scale: number): ImageData {
  if (photoCache && photoCache.scale === scale && photoCache.src === tex) return photoCache.img;
  const img = new ImageData(tex.w * scale, tex.h * scale);
  for (let y = 0; y < img.height; y += 1) {
    for (let x = 0; x < img.width; x += 1) {
      const s = (Math.floor(y / scale) * tex.w + Math.floor(x / scale)) * 4;
      img.data.set(tex.data.subarray(s, s + 4), (y * img.width + x) * 4);
    }
  }
  photoCache = { scale, img, src: tex };
  return img;
}

function pier(r: Diorama, a: Assets, f: FrameState): void {
  r.clear([10, 14, 30], [34, 32, 42]);
  r.fog = { color: [24, 26, 40], near: 8, far: 30 };
  r.ambient = [0.22, 0.24, 0.32];
  r.lights = [
    { pos: [3.6, 3.1, -2.9], color: [1.8, 1.1, 0.55], range: 4 },
    { pos: [-3, 6, 6], color: [0.25, 0.3, 0.45], range: 10 },
  ];
  r.wallCard(-18, 0, 36, 11, -14, { tex: a.skyline, emissive: true });
  r.quad([-30, 0, -14], [30, 0, -14], [30, 0, 10], [-30, 0, 10], flat(C.water));
  // The lamp's broken reflection.
  for (let k = 0; k < 7; k += 1) {
    const wob = f.animate ? Math.sin(f.time * 3 + k) * 0.15 : 0;
    r.floorCard(3.3 + wob + (k % 2) * 0.2, -2.4 + k * 0.5, 0.5, 0.12, 0.01, flat([255, 178, 92], true));
  }
  r.box([-30, 0, -5], [60, 0.9, 2.4], flat(C.quay), { top: flat(C.quayTop) });
  for (let x = 2.2; x < 9; x += 0.8) r.box([x, 0.9, -4.6], [0.08, 0.5, 0.08], flat(C.post));
  r.box([2.2, 1.36, -4.6], [7, 0.06, 0.08], flat(C.post));
  r.box([3.55, 0.9, -3.3], [0.1, 2.3, 0.1], flat(C.post));
  r.box([3.35, 3.15, -3.4], [0.5, 0.12, 0.3], flat(C.post), { bottom: flat(C.lampGlow, true) });
  // The orange boat, its motor and the rescuer reaching up; the man on the quay reaching down.
  const bob = f.animate ? Math.sin(f.time * 2) * 0.03 : 0;
  r.box([-2.6, 0 + bob, -1.6], [3.1, 0.42, 1.2], flat(C.boat), { top: flat([200, 70, 20]) });
  r.box([-2.95, 0.1 + bob, -1.2], [0.35, 0.55, 0.4], flat(C.post));
  r.billboard([-0.6, 0.35 + bob, -1.0], 1.15, 1.15, { tex: SPRITES.rescuer });
  r.billboard([0.75, 0.9, -2.75], 0.95, 0.95, { tex: SPRITES.resident });
  // Amara on the jetty in the foreground, seen from behind.
  r.box([-3, 0, 3.6], [8, 0.5, 2.6], flat([70, 60, 56]));
  r.billboard([-2.7, 0.5, 5.1], 1.1, 2.0, { tex: SPRITES.amaraBack });
}

const theCall: Draw = (ctx, r, image, a, f) => {
  const drift = f.animate ? Math.sin(f.time * 0.3) * 0.4 : 0;
  r.setCamera({ ...HOUSE, eye: [drift, HOUSE.eye[1], HOUSE.eye[2]] });
  const preview = f.t > 2;
  dollhouse(r, a, { ...baseHouse(a), screen: preview ? a.preview : null, timer: { hand: 0.45 } });
  ctx.putImageData(image, 0, 0);
  if (f.t < 1.4 && blink(f, 4)) {
    const phone = r.project([-5.85, 1.6, -3.35]);
    if (phone) drawLabel(ctx, 'RING', phone.x, phone.y - 12, P.safe);
  }
  if (preview) {
    const m = r.project(add(MONITOR, [0, 0.7, 0]));
    if (m) drawLabel(ctx, 'PREVIEW', m.x, m.y - 6, P.tungsten, 1, seg(f.t, 2, 2.3));
  }
  return { anchors: anchorsFor(r, ['amara', 'editor']) };
};

const standoff: Draw = (ctx, r, image, a, f) => {
  const push = easeInOut(seg(f.t, 0, 7));
  r.setCamera(camLerp({ ...STANDOFF, eye: [0, 5.2, 11.4] }, STANDOFF, push));
  const p = easeInOut(seg(f.t, 3.4, 4.6));
  const start: V3 = add(AMARA_HAND, [0.1, -0.1, 0]);
  const parcel = f.t < 3.4 ? start : lerp3(start, PARCEL_ON_DESK, p);
  dollhouse(r, a, { ...baseHouse(a), screen: a.preview, timer: { hand: 0.5 }, parcel: { at: parcel, tex: a.cipher } });
  ctx.putImageData(image, 0, 0);
  if (f.t > 4.6) {
    const s = r.project(add(PARCEL_ON_DESK, [0.35, 0.8, 0.25]));
    if (s) drawLabel(ctx, 'ENCRYPTED', s.x, s.y, P.amber, 1, seg(f.t, 4.6, 4.9));
  }
  return { anchors: anchorsFor(r, ['amara', 'editor']) };
};

const agencyMove: Draw = (ctx, r, image, a, f) => {
  r.setCamera(DESK);
  const check = since(f, 'check');
  const lock = since(f, 'lock');
  const coins: V3[] = [];
  if (lock >= 0) {
    for (let k = 0; k < 3; k += 1) {
      const p = seg(lock, 0.2 + k * 0.25, 0.6 + k * 0.25);
      if (p > 0 && p < 1) coins.push([SAFE_TOP_RIGHT[0] + (k - 1) * 0.15, lerp(4.6, SAFE_TOP_RIGHT[1], p * p), SAFE_TOP_RIGHT[2]]);
    }
  }
  const locked = lock >= 1.1;
  dollhouse(r, a, {
    ...baseHouse(a),
    screen: a.preview,
    ...(check >= 1.1 ? { screenBorder: [130, 240, 190] as Rgb } : {}),
    rightLamp: locked ? C.lampAmber : C.lampIdle,
    leftLamp: locked ? C.lampAmber : C.lampIdle,
    parcel: { at: PARCEL_ON_DESK, tex: a.cipher },
    coins,
    timer: { hand: 0.55 },
  });
  ctx.putImageData(image, 0, 0);
  const parcel = r.project(add(PARCEL_ON_DESK, [0.35, 0.42, 0.25]));
  const screen = r.project(MONITOR);
  if (check >= 0 && parcel && screen) {
    if (check < 1.2 || !f.animate) drawBeam(ctx, parcel.x, parcel.y, screen.x, screen.y, seg(check, 0, 0.9), P.match);
    if (check < 1.1 && f.animate) {
      // The HD proof covers a 15 × 15 grid. The comic replays its progress.
      const checked = Math.floor(225 * seg(check, 0, 1));
      ctx.save();
      for (let tile = 0; tile < 225; tile++) {
        ctx.fillStyle = tile < checked ? '#86efbe' : '#392c28';
        ctx.fillRect(Math.round(screen.x) - 30 + (tile % 15) * 4, Math.round(screen.y) - 15 + Math.floor(tile / 15) * 2, 3, 1);
      }
      ctx.restore();
    }
    if (check >= 1.1) drawLabel(ctx, 'HD MATCH', screen.x, screen.y - 40, P.match, 2, seg(check, 1.1, 1.3));
  } else if (check < 0 && blink(f) && parcel) {
    drawLabel(ctx, 'YOUR MOVE', parcel.x, parcel.y - 30, P.tungsten);
  }
  if (locked) {
    const box = r.project(SAFE_RIGHT);
    if (box) drawLabel(ctx, 'PRICE LOCKED', box.x + 10, box.y + 46, P.amber, 1, seg(lock, 1.1, 1.4));
  }
  return { anchors: anchorsFor(r, ['editor']) };
};

const amaraMove: Draw = (ctx, r, image, a, f) => {
  r.setCamera(ROOM);
  const deliver = since(f, 'deliver');
  const started = deliver >= 0.35;
  dollhouse(r, a, {
    ...baseHouse(a),
    screen: a.preview,
    leftLamp: started ? C.lampRed : C.lampAmber,
    rightLamp: started ? C.lampRed : C.lampAmber,
    padlock: started,
    parcel: { at: PARCEL_ON_DESK, tex: a.cipher },
    timer: { hand: 0.65, ...(started ? { mark: 0.75, window: 0.2 * seg(deliver, 0.35, 0.85) } : {}) },
    key: AMARA_HAND,
  });
  ctx.putImageData(image, 0, 0);
  const key = r.project(AMARA_HAND);
  halo(ctx, key, P.brassHi, 3, f.animate ? 0.18 + 0.08 * Math.sin(f.time * 4) : 0.2);
  if (key) {
    if (!started && blink(f)) drawLabel(ctx, 'YOUR MOVE', key.x, key.y - 24, P.tungsten);
    if (started) drawLabel(ctx, 'DELIVERY STARTED', key.x, key.y + 18, P.amber, 1, seg(deliver, 0.35, 0.7));
  }
  return { anchors: anchorsFor(r, ['amara']) };
};

const behindTheScenes: Draw = (ctx, r, image, a, f) => {
  r.setCamera(camLerp({ eye: [0, 4.8, 13.5], target: [0, 2.3, -1.4], fov: 44 }, { eye: [0, 3.4, 8.6], target: [0, 2.2, -1.4], fov: 44 }, easeInOut(seg(f.t, 0, 6))));
  const locked = f.t >= 0.6;
  const send = seg(f.t, 3.8, 4.7);
  const sent = f.t >= 4.7;
  const hand = lerp(0.48, 0.61, seg(f.t, 0.6, 2.0)) + (f.animate ? seg(f.t, 2.0, 30) * 0.06 : 0);
  const pull = seg(f.t, 2.0, 2.2) - seg(f.t, 2.3, 2.7);
  const refusedFlash = f.t > 2.2 && f.t < 3.2 && blink(f, 6);
  const keyAt: V3 | undefined = sent ? undefined : send > 0 ? lerp3(AMARA_HAND, SAFE_LEFT, easeInOut(send)) : AMARA_HAND;
  dollhouse(r, a, {
    ...baseHouse(a),
    screen: a.preview,
    leftLamp: sent ? C.lampGreen : locked ? C.lampRed : C.lampAmber,
    rightLamp: refusedFlash ? [255, 30, 20] : sent ? C.lampGreen : locked ? C.lampRed : C.lampAmber,
    padlock: locked && !sent,
    parcel: { at: PARCEL_ON_DESK, tex: a.cipher },
    timer: { hand: Math.min(hand, 0.95), mark: 0.75, ...(locked ? { window: 0.2 * seg(f.t, 0.6, 1.2) } : {}) },
    clock: lerp(0.93, 0.97, seg(f.t, 0, 6)),
    lever: f.animate ? Math.max(0, pull) : 0,
    ...(keyAt ? { key: keyAt } : {}),
  });
  ctx.putImageData(image, 0, 0);
  if (keyAt) halo(ctx, r.project(keyAt), P.brassHi, 3, 0.18 + (send > 0 ? 0.14 : 0));
  const box = r.project([0, SAFE.y + SAFE.h + 0.4, SAFE.z + SAFE.d]);
  if (box) {
    if (f.t >= 0.6 && f.t < 2.2) drawLabel(ctx, 'REFUNDS BLOCKED', box.x, box.y - 24, P.amber, 1, seg(f.t, 0.6, 0.9));
    if (f.t >= 2.2 && f.t < 4.7) drawLabel(ctx, 'REFUND REFUSED', box.x, box.y - 24, P.crack, 1, seg(f.t, 2.2, 2.5));
    if (sent) drawLabel(ctx, 'KEY SENT', box.x, box.y - 24, P.match, 2, seg(f.t, 4.7, 5.0));
  }
  return { anchors: anchorsFor(r, ['amara', 'editor']) };
};

const sameInstant: Draw = (ctx, r, image, a, f) => {
  r.setCamera({ eye: [0, 5.0, 15.5], target: [0, 2.1, -1], fov: 42 });
  const coins: V3[] = [];
  for (let k = 0; k < 6; k += 1) {
    const p = seg(f.t, 0.5 + k * 0.2, 1.2 + k * 0.2);
    if (p > 0 && p < 1) {
      const at = lerp3(SAFE_LEFT, add(AMARA_HAND, [0, 0.1, 0]), p);
      coins.push([at[0], at[1] + Math.sin(p * Math.PI) * 1.2, at[2]]);
    }
  }
  if (f.t >= 2.2 || !f.animate) for (let k = 0; k < 3; k += 1) coins.push(add(AMARA_HAND, [k * 0.08 - 0.08, 0.05 + k * 0.08, 0]));
  const decrypted = easeInOut(seg(f.t, 0.6, 2.2));
  decryptingTex(a.photo, a.cipher, decrypted, a.decrypt);
  dollhouse(r, a, {
    ...baseHouse(a),
    screen: a.decrypt,
    leftLamp: C.lampGreen,
    rightLamp: C.lampGreen,
    parcel: { at: PARCEL_ON_DESK, tex: a.decrypt, open: seg(f.t, 0.3, 0.8) },
    coins,
    timer: { hand: 0.83, mark: 0.75, window: 0.2 },
    clock: 0.98,
  });
  ctx.putImageData(image, 0, 0);
  // The double page: one gutter, two captions at the same instant.
  const gutter = r.project([0, 3, 2.6]);
  if (gutter) rect(ctx, gutter.x - 1, 0, 2, H, P.paper, 0.85);
  drawLabel(ctx, 'PAYMENT RECEIVED', W * 0.25, 36, P.brassHi, 1, seg(f.t, 1.9, 2.2));
  drawLabel(ctx, 'PHOTO DECRYPTED', W * 0.75, 36, P.match, 1, seg(f.t, 2.2, 2.5));
  // Inset panel: the agency's screen, full size, clearing row by row.
  if (f.t > 0.6 || !f.animate) {
    const inset = insetFor();
    const x = Math.round(W * 0.75 - 64);
    const y = 188;
    rect(ctx, x - 3, y - 3, 134, 78, P.paper);
    inset.data.set(a.decrypt.data);
    ctx.putImageData(inset, x, y);
  }
  return { anchors: anchorsFor(r, ['amara', 'editor']) };
};

const pageOne: Draw = (ctx, r, image, a, f) => {
  r.setCamera(PAGE_CLOSE);
  const stacks = f.animate ? Math.min(5, Math.floor(seg(f.t, 0.2, 3) * 6)) : 5;
  dollhouse(r, a, { ...baseHouse(a), page: a.printedPage, screen: a.photo, leftLamp: C.lampGreen, rightLamp: C.lampGreen, stacks, clock: 0.0, timer: { hand: 0.85 } });
  ctx.putImageData(image, 0, 0);
  // The editor stands off-frame to the left; place the speech bubble in the clear left margin,
  // away from the top-left chapter title and the front page in the center.
  return { anchors: { editor: { x: W * 0.17, y: H * 0.62 } } };
};

const DRAWS: readonly Draw[] = [frontPage, flashback, theCall, standoff, agencyMove, amaraMove, behindTheScenes, sameInstant, pageOne];

export function drawScene(ctx: Ctx, r: Diorama, image: ImageData, a: Assets, f: FrameState): FrameOut {
  const out = DRAWS[f.scene]!(ctx, r, image, a, f);
  drawChapter(ctx, SCENES[f.scene]!.title.toUpperCase());
  drawScreenFx(ctx, f.time, f.animate);
  return out;
}
