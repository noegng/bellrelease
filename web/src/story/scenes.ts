// The seven scenes: captions for the DOM, and one pure draw function for the canvas.
// `t` is the time since the scene started; with reduced motion it is huge, so every scene shows its final frame.
import {
  H,
  P,
  VAULT,
  W,
  drawAmara,
  drawArchive,
  drawBeam,
  drawBell,
  drawChapter,
  drawCoin,
  drawCrack,
  drawDarkroom,
  drawEditor,
  drawLabel,
  drawLatticeSeal,
  drawNewsroom,
  drawOldSeal,
  drawPeg,
  drawPrint,
  drawQuantumMachine,
  drawScreenFx,
  drawSparks,
  drawStamper,
  drawTitle,
  drawVault,
  vaultSockets,
  type Box,
  type PhotoArt,
} from './art';
import type { Cue } from './music';
import { easeInOut, easeOut, lerp, rect, seg, type Ctx } from './pixel';

export type Outcome = 'refused' | 'network' | 'accepted';
export type Branch = 'pay' | 'contest';

/** One delivery attempt in "Your turn": the answer from testnet lands later. Times in seconds. */
export interface Attempt {
  startedAt: number;
  outcome?: { type: Outcome; at: number };
}

export interface FrameState {
  scene: number;
  t: number;
  time: number;
  animate: boolean;
  photo: PhotoArt;
  edited: PhotoArt;
  /** Bounding box of the judge's edits, in photo pixels; null while the photo is untouched. */
  retouched: Box | null;
  attempt: Attempt | null;
  branch: Branch;
}

export interface SceneInfo {
  title: string;
  caption: string;
  /** Text alternative for the canvas. */
  alt: string;
  /** When the proof stamp lands, in seconds after the scene starts. */
  stampAt?: number;
  /** Sound effects in step with the animation: [seconds after the scene starts, cue]. */
  cues?: readonly (readonly [number, Cue])[];
}

export const RETOUCH_SCENE = 3;
export const SIGN_SCENE = 5;

export const SCENES: readonly SceneInfo[] = [
  {
    title: 'The shot',
    caption:
      'Midnight, in the storm. Amara, a freelance photographer, catches a rescuer reaching a resident stranded on a flooded quay. One frame. By morning, every newsroom will want it.',
    cues: [[1, 'shutter']],
    alt: 'Through a camera viewfinder: a rescuer in an orange boat reaches up to a resident on a flooded quay at night, in the rain. A flash, then the print develops under the red light of Amara’s darkroom.',
  },
  {
    title: 'The deal',
    caption:
      'A press agency wants the photo. It locks the fee in a strongbox with two seal slots: nothing comes out until this exact photo has been delivered, then accepted.',
    cues: [[1.1, 'coin'], [1.45, 'coin'], [1.8, 'coin'], [2.15, 'coin'], [2.5, 'coin']],
    alt: 'At the agency’s night desk, an editor looks at the photo on a screen. Gold coins drop into a steel strongbox with two empty seal slots, one for Amara, one for the agency.',
    stampAt: 3,
  },
  {
    title: 'The seal',
    caption:
      'Amara seals the photo with a new kind of seal, designed to resist the quantum computers of the future. News photos become archives for decades, so the seal has to last as long.',
    cues: [[1.3, 'stamp']],
    alt: 'In the darkroom, a stamp comes down on the corner of the print and leaves an amber seal engraved with a lattice pattern.',
    stampAt: 2.2,
  },
  {
    title: 'Your turn: retouch it',
    caption:
      'On the way to the agency, someone edits the picture. That someone is you: paint on the photo or pick a retouch, then try to deliver it. Each attempt asks the live contract on Stellar testnet; nothing is signed.',
    alt: 'The sealed photo lies under a lamp next to a brass bell. Paint on it, or use the retouch buttons below, then try the delivery.',
  },
  {
    title: 'The original',
    caption:
      'Amara delivers the real file. Her seal matches every pixel, so the bell rings and the delivery is accepted on-chain. A nod to Stellar’s Protocol 30, “Bell”, which made this seal checkable on-chain.',
    cues: [[1.9, 'bell']],
    alt: 'The original print slides into the strongbox. Amara’s amber seal lights up in the first slot and the brass bell rings.',
    stampAt: 2.6,
  },
  {
    title: 'The agency signs',
    caption:
      'The agency checks the photo and adds its own seal to the same file. The strongbox opens and the fee goes to Amara. Had the agency contested instead, the box would freeze: nobody could take the money alone.',
    cues: [[1, 'stamp'], [1.8, 'open'], [2.8, 'coin'], [3.05, 'coin'], [3.3, 'coin'], [3.55, 'coin'], [3.8, 'coin']],
    alt: 'The editor stamps a green seal in the second slot. The strongbox opens and gold coins fly to Amara.',
    stampAt: 4,
  },
  {
    title: 'Years later',
    caption:
      'A quantum machine of the future cracks an old-style seal. Not this one. Amara was paid, and the proof that this is the original still holds.',
    cues: [[1.2, 'crack'], [2.5, 'hold'], [3.4, 'win']],
    alt: 'In an archive, a quantum machine fires at an old red wax seal, which shatters, then at the lattice seal on Amara’s framed photo, which holds. The title BellRelease appears.',
    stampAt: 3,
  },
];

const CONTEST_CUES: readonly (readonly [number, Cue])[] = [[1, 'stamp'], [1.1, 'frost']];
const CONTEST_ALT =
  'The editor presses a contest seal in the second slot. Frost spreads over the strongbox: it stays shut and the coins stay inside.';

export function sceneCues(scene: number, branch: Branch): readonly (readonly [number, Cue])[] {
  return scene === SIGN_SCENE && branch === 'contest' ? CONTEST_CUES : (SCENES[scene]?.cues ?? []);
}

export function sceneAlt(scene: number, branch: Branch): string {
  return scene === SIGN_SCENE && branch === 'contest' ? CONTEST_ALT : SCENES[scene]!.alt;
}

/** Where the photo sits in "Your turn", so clicks can be mapped to photo pixels. */
export const PHOTO_AT = { x: 104, y: 42, scale: 2 } as const;

export function photoPixelAt(canvasX: number, canvasY: number): { x: number; y: number } | null {
  const x = Math.floor((canvasX - PHOTO_AT.x) / PHOTO_AT.scale);
  const y = Math.floor((canvasY - PHOTO_AT.y) / PHOTO_AT.scale);
  return x >= 0 && y >= 0 && x < 128 && y < 72 ? { x, y } : null;
}

const VAULT_AT = { x: 180, y: 108 } as const;

export function drawScene(ctx: Ctx, f: FrameState): void {
  switch (f.scene) {
    case 0:
      shot(ctx, f);
      break;
    case 1:
      deal(ctx, f);
      break;
    case 2:
      seal(ctx, f);
      break;
    case 3:
      yourTurn(ctx, f);
      break;
    case 4:
      original(ctx, f);
      break;
    case 5:
      agencySigns(ctx, f);
      break;
    default:
      yearsLater(ctx, f);
  }
  drawChapter(ctx, `${f.scene + 1} - ${SCENES[f.scene]!.title.split(':')[0]!.toUpperCase()}`);
  drawScreenFx(ctx, f.time, f.animate);
}

const blink = (f: FrameState, hz = 2): boolean => !f.animate || Math.floor(f.time * hz) % 2 === 0;

/** The desk front, drawn over characters standing behind it. */
function deskFront(ctx: Ctx, x: number, w: number): void {
  rect(ctx, x, 190, w, 80, P.wood);
  rect(ctx, x, 190, w, 3, P.woodHi);
}

function shot(ctx: Ctx, f: FrameState): void {
  const { t } = f;
  if (t < 1.9) {
    rect(ctx, 0, 0, W, H, '#000');
    const shake = t < 1 && f.animate ? Math.round(Math.sin(f.time * 9)) : 0;
    ctx.putImageData(f.photo.at(3), 48 + shake, 27);
    const white = '#f6f2ea';
    for (const [x, y, sx, sy] of [[60, 38, 1, 1], [420, 38, -1, 1], [60, 232, 1, -1], [420, 232, -1, -1]] as const) {
      rect(ctx, sx > 0 ? x : x - 16, y, 16, 2, white);
      rect(ctx, x, sy > 0 ? y : y - 16, 2, 16, white);
    }
    rect(ctx, 228, 128, 24, 1, white, 0.7);
    rect(ctx, 228, 141, 24, 1, white, 0.7);
    rect(ctx, 228, 128, 1, 14, white, 0.7);
    rect(ctx, 251, 128, 1, 14, white, 0.7);
    if (t >= 1) rect(ctx, 0, 0, W, H, '#fff', 1 - seg(t, 1, 1.6));
    return;
  }
  drawDarkroom(ctx);
  drawAmara(ctx, 50, 126);
  const print = drawPrint(ctx, f.photo, 176, 50, 2, { develop: seg(t, 2.4, 4.4), safelight: 1 });
  drawPeg(ctx, print.x + 14, 42);
  drawPeg(ctx, print.x + print.w - 14, 44);
  if (t < 4.4 && blink(f)) drawLabel(ctx, 'DEVELOPING', print.x + print.w / 2, 202, P.paper);
  rect(ctx, 0, 0, W, H, '#000', 1 - seg(t, 1.9, 2.4));
}

function deal(ctx: Ctx, f: FrameState): void {
  const { t } = f;
  drawNewsroom(ctx, f.time, f.animate);
  drawEditor(ctx, 34, 112);
  deskFront(ctx, 0, W);
  // Monitor with the photo.
  rect(ctx, 96, 140, 76, 46, '#1a1418');
  ctx.putImageData(f.photo.at(0.5), 102, 145);
  rect(ctx, 130, 186, 12, 6, '#1a1418');
  let landed = 0;
  for (let k = 0; k < 5; k += 1) {
    const p = seg(t, 0.6 + k * 0.35, 1.1 + k * 0.35);
    if (p >= 1) landed += 1;
    else if (p > 0) drawCoin(ctx, VAULT_AT.x + VAULT.w / 2 + (k - 2) * 3, lerp(-8, VAULT_AT.y, p * p));
  }
  drawVault(ctx, VAULT_AT.x, VAULT_AT.y, { open: 0, sealA: false, sealB: false, frost: 0, coins: landed }, f.time);
  if (t > 2.7) drawLabel(ctx, 'TWO SEALS TO OPEN', VAULT_AT.x + VAULT.w / 2, 90, P.tungsten, 1, seg(t, 2.7, 3));
}

function seal(ctx: Ctx, f: FrameState): void {
  const { t } = f;
  drawDarkroom(ctx);
  drawAmara(ctx, 40, 126);
  const print = drawPrint(ctx, f.photo, 150, 50, 2, { safelight: 1 });
  drawPeg(ctx, print.x + 14, 42);
  drawPeg(ctx, print.x + print.w - 14, 44);
  const cx = print.x + print.w - 18;
  const cy = print.y + 18;
  if (t >= 1.3) drawLatticeSeal(ctx, cx, cy, 14, 'amara', 1, f.animate ? seg(t, 2, 2.8) : 0);
  const press = t < 1.4 ? easeInOut(seg(t, 0.5, 1.3)) : 1 - easeInOut(seg(t, 1.5, 2));
  if (t < 2) drawStamper(ctx, cx, cy, press, 'amara');
  if (t > 1.8) drawLabel(ctx, 'A NEW KIND OF SEAL', print.x + 70, 204, P.sealHi, 1, seg(t, 1.8, 2.1));
}

function yourTurn(ctx: Ctx, f: FrameState): void {
  drawNewsroom(ctx, f.time, f.animate);
  const print = drawPrint(ctx, f.edited, PHOTO_AT.x, PHOTO_AT.y, PHOTO_AT.scale);
  const cx = print.x + print.w - 16;
  const cy = print.y + 16;
  drawLatticeSeal(ctx, cx, cy, 13, 'amara');
  const box = f.retouched;
  if (box && blink(f, 3)) {
    const s = PHOTO_AT.scale;
    const bx = print.x + box.x * s - 2;
    const by = print.y + box.y * s - 2;
    const bw = box.w * s + 4;
    const bh = box.h * s + 4;
    for (let i = 0; i < bw; i += 4) {
      rect(ctx, bx + i, by, 2, 1, P.amber);
      rect(ctx, bx + i, by + bh, 2, 1, P.amber);
    }
    for (let i = 0; i < bh; i += 4) {
      rect(ctx, bx, by + i, 1, 2, P.amber);
      rect(ctx, bx + bw, by + i, 1, 2, P.amber);
    }
  }
  // The bell, on a bracket to the right.
  rect(ctx, 404, 92, 40, 4, '#3a3036');
  const bell = { x: 424, y: 110 };
  const attempt = f.attempt;
  const labelY = 194;
  if (!attempt) {
    drawBell(ctx, bell.x, bell.y, { scale: 2 });
    if (!box && blink(f)) drawLabel(ctx, 'PAINT ON THE PHOTO', W / 2, labelY, P.tungsten);
    if (box) drawLabel(ctx, 'RETOUCHED', W / 2, labelY, P.amber);
    return;
  }
  const dt = f.animate ? f.time - attempt.startedAt : 1e3;
  const outcome = attempt.outcome;
  if (!outcome) {
    drawBell(ctx, bell.x, bell.y, { scale: 2 });
    if (blink(f, 3)) drawLabel(ctx, 'ASKING TESTNET', W / 2, labelY, P.amber);
    return;
  }
  const after = f.animate ? dt - Math.max(outcome.at - attempt.startedAt, 0.4) : 1e3;
  if (outcome.type === 'refused') {
    drawCrack(ctx, cx, cy, seg(after, 0, 0.5));
    const shake = f.animate ? Math.sin(after * 30) * 0.3 * (1 - seg(after, 0, 0.6)) : 0;
    drawBell(ctx, bell.x, bell.y, { swing: shake, muted: true, scale: 2 });
    if (after >= 0) drawLabel(ctx, 'REFUSED', W / 2, labelY - 4, P.crack, 2);
  } else {
    drawBell(ctx, bell.x, bell.y, { scale: 2 });
    drawLabel(ctx, outcome.type === 'network' ? 'NO SIGNAL' : 'NOT REFUSED?', W / 2, labelY - 4, P.amber, 2);
  }
}

/** Bell ringing from `start`: swing decays, waves keep coming for a few seconds. */
function ringing(f: FrameState, start: number): { swing: number; ring: number } {
  const since = f.t - start;
  if (since < 0) return { swing: 0, ring: 0 };
  if (!f.animate) return { swing: 0, ring: 0.3 };
  return { swing: Math.sin(since * 10) * Math.exp(-since * 0.8), ring: since < 3 ? (f.time * 1.4) % 1 : 0 };
}

function original(ctx: Ctx, f: FrameState): void {
  const { t } = f;
  drawNewsroom(ctx, f.time, f.animate);
  drawEditor(ctx, 392, 112);
  deskFront(ctx, 0, W);
  rect(ctx, 352, 58, 3, 16, '#3a3036');
  rect(ctx, 352, 56, 26, 3, '#3a3036');
  drawBell(ctx, 372, 72, { ...ringing(f, 1.9), scale: 2 });
  const slotX = VAULT_AT.x + VAULT.w / 2 - 64;
  const x = lerp(-140, slotX, easeOut(seg(t, 0.2, 1.2)));
  const y = lerp(24, VAULT_AT.y + 4, easeInOut(seg(t, 1.3, 1.9)));
  if (t < 1.9) drawPrint(ctx, f.photo, x, y, 1, { border: 3, clipY: VAULT_AT.y });
  drawVault(ctx, VAULT_AT.x, VAULT_AT.y, { open: 0, sealA: t >= 1.9, sealB: false, frost: 0, coins: 5 }, f.time);
  if (t > 2.2) drawLabel(ctx, 'DELIVERED', VAULT_AT.x + VAULT.w / 2, 214, P.sealHi, 2, seg(t, 2.2, 2.5));
}

function agencySigns(ctx: Ctx, f: FrameState): void {
  const { t } = f;
  const contest = f.branch === 'contest';
  drawNewsroom(ctx, f.time, f.animate);
  drawEditor(ctx, 34, 112);
  const paidAt = 3.9;
  drawAmara(ctx, 404, 112, !contest && t > paidAt && f.animate ? Math.abs(Math.sin(f.time * 6)) * 3 : 0);
  deskFront(ctx, 0, W);
  const { b } = vaultSockets(VAULT_AT.x, VAULT_AT.y);
  const stamped = t >= 1;
  const open = contest ? 0 : easeInOut(seg(t, 1.8, 2.4));
  const flying = contest ? [] : [0, 1, 2, 3, 4].map((k) => seg(t, 2.6 + k * 0.25, 3.2 + k * 0.25));
  const inside = contest ? 5 : flying.filter((p) => p === 0).length;
  drawVault(ctx, VAULT_AT.x, VAULT_AT.y, { open, sealA: true, sealB: stamped, frost: contest ? seg(t, 1, 2.2) : 0, coins: inside }, f.time);
  const press = t < 1.1 ? easeInOut(seg(t, 0.4, 1)) : 1 - easeInOut(seg(t, 1.2, 1.6));
  if (t < 1.6) drawStamper(ctx, b[0], b[1], press, 'agency');
  flying.forEach((p, k) => {
    if (p <= 0 || p >= 1) return;
    const x = lerp(VAULT_AT.x + VAULT.w / 2, 428, p);
    const y = lerp(VAULT_AT.y + 70, 150, p) - Math.sin(p * Math.PI) * 50;
    drawCoin(ctx, x + k, y);
  });
  if (contest) {
    if (t > 2) drawLabel(ctx, 'FROZEN', VAULT_AT.x + VAULT.w / 2, 210, '#d6efff', 2, seg(t, 2, 2.3));
    if (t > 2.6) drawLabel(ctx, 'NOBODY TAKES IT ALONE', VAULT_AT.x + VAULT.w / 2, 232, '#d6efff', 1, seg(t, 2.6, 2.9));
  } else if (t > paidAt) {
    for (let k = 0; k < 5; k += 1) drawCoin(ctx, 412 + k * 7, 186 - (k % 2) * 3);
    drawLabel(ctx, 'PAID', 428, 96, P.brassHi, 2, seg(t, paidAt, paidAt + 0.3));
  }
}

function yearsLater(ctx: Ctx, f: FrameState): void {
  const { t } = f;
  drawArchive(ctx);
  // An old document under an old-style wax seal.
  rect(ctx, 30, 148, 84, 58, '#d8c8a8');
  for (let k = 0; k < 6; k += 1) rect(ctx, 36, 156 + k * 6, k === 5 ? 40 : 70, 2, '#8e826e');
  const old = { x: 96, y: 196 };
  // Amara's framed photo with the lattice seal.
  rect(ctx, 194, 90, 140, 84, '#3a2a20');
  const print = drawPrint(ctx, f.photo, 200, 96, 1, { border: 2 });
  const lattice = { x: print.x + print.w - 12, y: print.y + 12 };
  drawLatticeSeal(ctx, lattice.x, lattice.y, 11, 'amara');
  drawAmara(ctx, 134, 140);
  for (let k = 0; k < 4; k += 1) drawCoin(ctx, 140 + k * 9, 230);
  drawQuantumMachine(ctx, 410, f.time, f.animate);
  const core = { x: 410, y: 112 };
  drawBeam(ctx, core.x, core.y, old.x, old.y, t < 1.4 ? seg(t, 0.6, 1.2) : 0);
  drawOldSeal(ctx, old.x, old.y, seg(t, 1.2, 2));
  if (t > 1.6) drawLabel(ctx, 'OLD SEAL: CRACKED', 72, 128, P.crack, 1, seg(t, 1.6, 1.9));
  drawBeam(ctx, core.x, core.y, lattice.x, lattice.y, t > 2 && t < 2.9 ? seg(t, 2, 2.5) : 0);
  drawSparks(ctx, lattice.x, lattice.y, seg(t, 2.5, 3.2));
  if (t > 2.6) drawLabel(ctx, 'STILL HOLDS', lattice.x - 40, 184, P.sealHi, 1, seg(t, 2.6, 2.9));
  drawTitle(ctx, seg(t, 3.4, 4));
}
