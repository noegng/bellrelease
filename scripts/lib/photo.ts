// Amara's news photo, drawn pixel by pixel in code: a rescuer in an orange boat reaches a resident
// stranded on a flooded quay, at night, in the storm. Deterministic, so `fixtures/amara-original.png`
// can be rebuilt byte for byte from this file (see scripts/make-photo.ts).

export const PHOTO_W = 128;
export const PHOTO_H = 72;

export interface Photo {
  width: number;
  height: number;
  /** 3 bytes per pixel, row by row. */
  rgb: Uint8Array;
}

type Rgb = readonly [number, number, number];
const c = (hex: number): Rgb => [(hex >> 16) & 0xff, (hex >> 8) & 0xff, hex & 0xff];

/** The rescuer's box on the photo, so the page can show where the "Erase the rescuer" retouch lands. */
export const RESCUER_BOX = { x: 57, y: 36, w: 18, h: 17 } as const;

/** Deterministic PRNG (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function blank(): Photo {
  return { width: PHOTO_W, height: PHOTO_H, rgb: new Uint8Array(PHOTO_W * PHOTO_H * 3) };
}

/** Blends `color` over one pixel; out-of-frame pixels are ignored. */
export function plot(photo: Photo, x: number, y: number, color: Rgb, alpha = 1): void {
  const px = Math.round(x);
  const py = Math.round(y);
  if (px < 0 || py < 0 || px >= photo.width || py >= photo.height) return;
  const i = (py * photo.width + px) * 3;
  for (let k = 0; k < 3; k++) photo.rgb[i + k] = Math.round(photo.rgb[i + k]! * (1 - alpha) + color[k]! * alpha);
}

function rect(photo: Photo, x: number, y: number, w: number, h: number, color: Rgb, alpha = 1): void {
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) plot(photo, xx, yy, color, alpha);
}

function disc(photo: Photo, cx: number, cy: number, r: number, color: Rgb, alpha: number, soft = false): void {
  for (let y = Math.floor(cy - r); y <= cy + r; y++) {
    for (let x = Math.floor(cx - r); x <= cx + r; x++) {
      const d = Math.hypot(x - cx, y - cy) / r;
      if (d <= 1) plot(photo, x, y, color, soft ? alpha * (1 - d) ** 2 : alpha);
    }
  }
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

const QUAY_Y = 40;
const WATER_Y = 45;
const LAMP_X = 100;

function sky(photo: Photo): void {
  for (let y = 0; y < QUAY_Y; y++) {
    const row = mix(c(0x0b1020), c(0x34303a), (y / QUAY_Y) ** 1.6);
    rect(photo, 0, y, PHOTO_W, 1, row);
  }
  // Storm clouds: soft bands that the city glow lights from below.
  for (const [cx, cy, r] of [[18, 6, 14], [48, 3, 16], [80, 8, 13], [118, 4, 15], [62, 14, 10]] as const) {
    disc(photo, cx, cy, r, c(0x2b3145), 0.55, true);
  }
  // Lightning far away, top right.
  const bolt: [number, number][] = [[112, 0], [109, 5], [113, 8], [108, 14], [111, 17], [107, 22]];
  for (let k = 0; k + 1 < bolt.length; k++) {
    const [x0, y0] = bolt[k]!;
    const [x1, y1] = bolt[k + 1]!;
    for (let s = 0; s <= 8; s++) {
      const x = lerp(x0, x1, s / 8);
      const y = lerp(y0, y1, s / 8);
      disc(photo, x, y, 2.5, c(0x8c9bd6), 0.25, true);
      plot(photo, x, y, c(0xeef2ff));
    }
  }
}

function city(photo: Photo, random: () => number): void {
  let x = 0;
  while (x < PHOTO_W) {
    const w = 7 + Math.floor(random() * 10);
    const top = 14 + Math.floor(random() * 16);
    rect(photo, x, top, w, QUAY_Y - top, c(0x121521));
    rect(photo, x, top, w, 1, c(0x1d2232));
    for (let wy = top + 3; wy < QUAY_Y - 3; wy += 4) {
      for (let wx = x + 2; wx < x + w - 2; wx += 3) {
        const lit = random();
        if (lit < 0.28) rect(photo, wx, wy, 1, 2, lit < 0.1 ? c(0xffd18a) : c(0xb57b3e));
      }
    }
    x += w + (random() < 0.3 ? 2 : 0);
  }
}

function quay(photo: Photo): void {
  rect(photo, 0, QUAY_Y, PHOTO_W, WATER_Y - QUAY_Y, c(0x55525a));
  rect(photo, 0, QUAY_Y, PHOTO_W, 1, c(0x7d7a80));
  for (let x = 3; x < PHOTO_W; x += 9) rect(photo, x, QUAY_Y + 1, 1, WATER_Y - QUAY_Y - 1, c(0x38363e));
  // Railing posts and a bollard.
  for (let x = 82; x < PHOTO_W; x += 8) rect(photo, x, QUAY_Y - 5, 1, 5, c(0x2a2a30));
  rect(photo, 82, QUAY_Y - 5, PHOTO_W - 82, 1, c(0x3a3a42));
  rect(photo, 90, QUAY_Y - 3, 3, 3, c(0x26262c));
}

function lamp(photo: Photo): void {
  disc(photo, LAMP_X, 17, 22, c(0xffa04a), 0.35, true);
  rect(photo, LAMP_X, 17, 1, QUAY_Y - 17, c(0x18181d));
  rect(photo, LAMP_X - 2, 15, 5, 2, c(0x18181d));
  rect(photo, LAMP_X - 1, 17, 3, 1, c(0xffe1a3));
  disc(photo, LAMP_X, 18, 5, c(0xffd08a), 0.5, true);
}

function water(photo: Photo, random: () => number): void {
  for (let y = WATER_Y; y < PHOTO_H; y++) {
    rect(photo, 0, y, PHOTO_W, 1, mix(c(0x1c2d36), c(0x0a1419), (y - WATER_Y) / (PHOTO_H - WATER_Y)));
  }
  // The lamp's reflection: broken warm streaks under it.
  for (let y = WATER_Y; y < PHOTO_H; y++) {
    const fade = 1 - (y - WATER_Y) / (PHOTO_H - WATER_Y);
    const wobble = Math.round(Math.sin(y * 1.7) * 2);
    rect(photo, LAMP_X - 2 + wobble, y, 4 + (y % 3), 1, c(0xffb25c), 0.55 * fade);
  }
  for (let k = 0; k < 70; k++) {
    const x = Math.floor(random() * PHOTO_W);
    const y = WATER_Y + 1 + Math.floor(random() * (PHOTO_H - WATER_Y - 1));
    rect(photo, x, y, 2 + Math.floor(random() * 4), 1, c(0x3f5d6b), 0.7);
  }
}

function boat(photo: Photo): void {
  // Wake behind the outboard motor.
  for (let k = 0; k < 14; k++) rect(photo, 30 - k * 2, 58 + (k % 2), 3, 1, c(0xb9ccd3), 0.6 - k * 0.04);
  rect(photo, 33, 50, 4, 6, c(0x2c2c30)); // motor
  rect(photo, 34, 49, 2, 1, c(0x4a4a50));
  rect(photo, 36, 52, 36, 5, c(0xff6a1a)); // inflatable hull
  rect(photo, 36, 52, 36, 1, c(0xffa25a));
  rect(photo, 38, 57, 33, 2, c(0x8a2c08));
  rect(photo, 71, 53, 2, 3, c(0xe85512));
  rect(photo, 44, 54, 10, 1, c(0xfff1d6)); // hull lettering stripe
}

function resident(photo: Photo): void {
  // On the quay, crouching to reach down, in a blue coat.
  rect(photo, 77, 30, 3, 3, c(0xc28a64)); // head
  rect(photo, 77, 29, 3, 1, c(0x2a1c16)); // hair
  rect(photo, 76, 33, 5, 5, c(0x3b5ba8)); // coat
  rect(photo, 75, 34, 2, 3, c(0x2f4a8c)); // reaching arm
  rect(photo, 74, 36, 1, 1, c(0xc28a64)); // hand
  rect(photo, 77, 38, 4, 2, c(0x23232a)); // legs
}

function rescuer(photo: Photo): void {
  rect(photo, 59, 40, 4, 2, c(0xffd400)); // helmet
  rect(photo, 59, 42, 4, 3, c(0xb07850)); // face
  rect(photo, 58, 45, 6, 8, c(0xff3b1f)); // jacket, legs hidden by the hull
  rect(photo, 58, 48, 6, 1, c(0xe8f0f0)); // reflective stripe
  // Arm raised towards the resident's hand.
  for (const [x, y] of [[64, 45], [65, 44], [66, 43], [67, 42], [68, 41], [69, 40], [70, 39], [71, 38]] as const) {
    rect(photo, x, y, 2, 2, c(0xff3b1f));
  }
  rect(photo, 72, 37, 2, 1, c(0xb07850));
}

function rain(photo: Photo, random: () => number): void {
  for (let k = 0; k < 150; k++) {
    const x = random() * PHOTO_W;
    const y = random() * PHOTO_H;
    for (let s = 0; s < 3; s++) plot(photo, x - s * 0.5, y + s, c(0xa9bccf), 0.32);
  }
}

function grain(photo: Photo, random: () => number): void {
  for (let i = 0; i < photo.rgb.length; i += 3) {
    const n = Math.round((random() - 0.5) * 10);
    for (let k = 0; k < 3; k++) photo.rgb[i + k] = Math.max(0, Math.min(255, photo.rgb[i + k]! + n));
  }
}

/** The photo Amara shot. `rescuer: false` is the retouch "Erase the rescuer". */
export function renderPhoto({ rescuer: withRescuer = true }: { rescuer?: boolean } = {}): Photo {
  const photo = blank();
  const random = rng(0xa3a7a);
  sky(photo);
  city(photo, random);
  lamp(photo);
  quay(photo);
  water(photo, random);
  resident(photo);
  if (withRescuer) rescuer(photo);
  boat(photo);
  rain(photo, random);
  grain(photo, random);
  return photo;
}

/** The reference retouch kept in fixtures/amara-retouched.png: the rescuer erased. */
export function retouchedPhoto(): Photo {
  return renderPhoto({ rescuer: false });
}

/** The retouch "Add smoke": a grey plume rising from the boat. Returns a copy. */
export function addSmoke(photo: Photo): Photo {
  const out: Photo = { ...photo, rgb: photo.rgb.slice() };
  const puffs: [number, number, number][] = [[40, 46, 5], [36, 38, 7], [30, 28, 9], [22, 18, 11], [14, 8, 12]];
  for (const [x, y, r] of puffs) disc(out, x, y, r, c(0x8b8f96), 0.8, true);
  for (const [x, y, r] of puffs) disc(out, x + 2, y - 2, r * 0.6, c(0xb4b8be), 0.6, true);
  return out;
}
