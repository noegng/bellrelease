// A tiny software 3D renderer for the comic's dioramas: real volumes in perspective, a depth buffer,
// lamps that light the set, and an ordered dither that keeps every shade a pixel-art band.
// It writes into its own RGBA buffer, so it runs (and is tested) without a browser.

export type V3 = readonly [number, number, number];
export type Rgb = readonly [number, number, number];

/** RGBA texture, top row first. Texels with alpha below 128 are not drawn. */
export interface Tex {
  w: number;
  h: number;
  data: Uint8ClampedArray;
}

export function makeTex(w: number, h: number): Tex {
  return { w, h, data: new Uint8ClampedArray(w * h * 4) };
}

export interface Material {
  /** Flat colour, 0..255; ignored when `tex` is set. */
  color?: Rgb;
  tex?: Tex;
  /** Glows on its own: screens, bulbs, the safelight. Not lit, not dithered. */
  emissive?: boolean;
  /** Drawn from both sides: paper, prints, sprites. */
  twoSided?: boolean;
}

export interface Light {
  pos: V3;
  /** Multiplier per channel; 1 is full strength at the lamp. */
  color: Rgb;
  /** Distance where the light falls to half. */
  range: number;
  /** Only lights points with x inside this range: keeps each room's lamp in its room. */
  clipX?: readonly [number, number];
}

export interface Camera {
  eye: V3;
  target: V3;
  /** Vertical field of view, degrees. */
  fov: number;
}

export interface Fog {
  color: Rgb;
  near: number;
  far: number;
}

type Face = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom';

// Vertex in camera space with its attributes.
interface CV {
  x: number;
  y: number;
  z: number;
  u: number;
  v: number;
  r: number;
  g: number;
  b: number;
}

const NEAR = 0.05;
const LEVELS = 6;
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((n) => (n + 0.5) / 16);

const sub = (a: V3, b: V3): [number, number, number] => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): [number, number, number] => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): [number, number, number] => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const mix3 = (a: V3, b: V3, t: number): [number, number, number] => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

export class Diorama {
  readonly pixels: Uint8ClampedArray<ArrayBuffer>;
  private readonly depth: Float32Array;
  ambient: Rgb = [0.1, 0.1, 0.1];
  lights: Light[] = [];
  fog: Fog | null = null;
  private vp = { x: 0, y: 0, w: 0, h: 0 };
  private eye: V3 = [0, 0, 10];
  private right: V3 = [1, 0, 0];
  private up: V3 = [0, 1, 0];
  private fwd: V3 = [0, 0, -1];
  private focal = 1;

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.pixels = new Uint8ClampedArray(width * height * 4);
    this.depth = new Float32Array(width * height);
    this.vp = { x: 0, y: 0, w: width, h: height };
  }

  setViewport(x: number, y: number, w: number, h: number): void {
    this.vp = { x, y, w, h };
  }

  setCamera({ eye, target, fov }: Camera): void {
    this.eye = eye;
    this.fwd = norm(sub(target, eye));
    this.right = norm(cross(this.fwd, [0, 1, 0]));
    this.up = cross(this.right, this.fwd);
    this.focal = this.vp.h / 2 / Math.tan((fov * Math.PI) / 360);
  }

  /** Fills the viewport with a vertical gradient and resets its depth. */
  clear(top: Rgb, bottom: Rgb): void {
    const { x, y, w, h } = this.vp;
    for (let row = 0; row < h; row += 1) {
      const t = h > 1 ? row / (h - 1) : 0;
      const c = mix3(top, bottom, t);
      for (let col = 0; col < w; col += 1) {
        const i = (y + row) * this.width + x + col;
        this.depth[i] = 0;
        this.pixels[i * 4] = c[0];
        this.pixels[i * 4 + 1] = c[1];
        this.pixels[i * 4 + 2] = c[2];
        this.pixels[i * 4 + 3] = 255;
      }
    }
  }

  /** Screen position of a world point, or null behind the camera. `z` is the distance along the view. */
  project(p: V3): { x: number; y: number; z: number } | null {
    const d = sub(p, this.eye);
    const z = dot(d, this.fwd);
    if (z < NEAR) return null;
    return {
      x: this.vp.x + this.vp.w / 2 + (dot(d, this.right) / z) * this.focal,
      y: this.vp.y + this.vp.h / 2 - (dot(d, this.up) / z) * this.focal,
      z,
    };
  }

  /** Light reaching a point with normal `n`, per channel. */
  private lightAt(p: V3, n: V3): [number, number, number] {
    const out: [number, number, number] = [this.ambient[0], this.ambient[1], this.ambient[2]];
    for (const l of this.lights) {
      if (l.clipX && (p[0] < l.clipX[0] || p[0] > l.clipX[1])) continue;
      const d = sub(l.pos, p);
      const dist = Math.hypot(d[0], d[1], d[2]) || 1;
      const lambert = Math.max(0, dot(n, d) / dist);
      const k = lambert / (1 + (dist / l.range) ** 2);
      out[0] += l.color[0] * k;
      out[1] += l.color[1] * k;
      out[2] += l.color[2] * k;
    }
    return out;
  }

  /**
   * A quad a (top-left), b (top-right), c (bottom-right), d (bottom-left), textured top-left to
   * bottom-right. Its front side is the one from which the corners run clockwise.
   */
  quad(a: V3, b: V3, c: V3, d: V3, mat: Material): void {
    let n = norm(cross(sub(d, a), sub(b, a)));
    const centre = mix3(mix3(a, b, 0.5), mix3(d, c, 0.5), 0.5);
    if (dot(n, sub(this.eye, centre)) <= 0) {
      if (!mat.twoSided) return;
      n = [-n[0], -n[1], -n[2]];
    }
    // Large faces are split so lamps can paint pools of light across them.
    const nx = Math.min(12, Math.max(1, Math.ceil(Math.hypot(...sub(b, a)) / 0.7)));
    const ny = Math.min(12, Math.max(1, Math.ceil(Math.hypot(...sub(d, a)) / 0.7)));
    const grid: CV[] = [];
    for (let j = 0; j <= ny; j += 1) {
      for (let i = 0; i <= nx; i += 1) {
        const s = i / nx;
        const t = j / ny;
        const p = mix3(mix3(a, b, s), mix3(d, c, s), t);
        const light = mat.emissive ? ([1, 1, 1] as const) : this.lightAt(p, n);
        const rel = sub(p, this.eye);
        grid.push({ x: dot(rel, this.right), y: dot(rel, this.up), z: dot(rel, this.fwd), u: s, v: t, r: light[0], g: light[1], b: light[2] });
      }
    }
    for (let j = 0; j < ny; j += 1) {
      for (let i = 0; i < nx; i += 1) {
        const k = j * (nx + 1) + i;
        const p0 = grid[k]!;
        const p1 = grid[k + 1]!;
        const p2 = grid[k + nx + 2]!;
        const p3 = grid[k + nx + 1]!;
        this.triangle([p0, p1, p2], mat);
        this.triangle([p0, p2, p3], mat);
      }
    }
  }

  /** An axis-aligned box from `min`, sized `size`; `faces` overrides or hides (null) single faces. */
  box(min: V3, size: V3, mat: Material, faces: Partial<Record<Face, Material | null>> = {}): void {
    const [x0, y0, z0] = min;
    const x1 = x0 + size[0];
    const y1 = y0 + size[1];
    const z1 = z0 + size[2];
    const sides: [Face, V3, V3, V3, V3][] = [
      ['front', [x0, y1, z1], [x1, y1, z1], [x1, y0, z1], [x0, y0, z1]],
      ['back', [x1, y1, z0], [x0, y1, z0], [x0, y0, z0], [x1, y0, z0]],
      ['right', [x1, y1, z1], [x1, y1, z0], [x1, y0, z0], [x1, y0, z1]],
      ['left', [x0, y1, z0], [x0, y1, z1], [x0, y0, z1], [x0, y0, z0]],
      ['top', [x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]],
      ['bottom', [x0, y0, z1], [x1, y0, z1], [x1, y0, z0], [x0, y0, z0]],
    ];
    for (const [face, a, b, c, d] of sides) {
      const m = face in faces ? faces[face] : mat;
      if (m) this.quad(a, b, c, d, m);
    }
  }

  /** A flat card lying on a horizontal surface at height y; its texture's top row points to -z. */
  floorCard(x0: number, z0: number, w: number, d: number, y: number, mat: Material): void {
    this.quad([x0, y, z0], [x0 + w, y, z0], [x0 + w, y, z0 + d], [x0, y, z0 + d], mat);
  }

  /** A card standing against a wall that faces +z, at depth z. */
  wallCard(x0: number, y0: number, w: number, h: number, z: number, mat: Material): void {
    this.quad([x0, y0 + h, z], [x0 + w, y0 + h, z], [x0 + w, y0, z], [x0, y0, z], mat);
  }

  /** An upright sprite whose feet stand at `feet`, turned to face the camera. */
  billboard(feet: V3, w: number, h: number, mat: Material): void {
    const side = norm([this.right[0], 0, this.right[2]]);
    const hx = (side[0] * w) / 2;
    const hz = (side[2] * w) / 2;
    const [x, y, z] = feet;
    this.quad([x - hx, y + h, z - hz], [x + hx, y + h, z + hz], [x + hx, y, z + hz], [x - hx, y, z - hz], { ...mat, twoSided: true });
  }

  /** Clips a camera-space triangle against the near plane, then rasterises what is left. */
  private triangle(tri: CV[], mat: Material): void {
    let poly = tri;
    if (tri.some((p) => p.z < NEAR)) {
      const out: CV[] = [];
      for (let i = 0; i < tri.length; i += 1) {
        const p = tri[i]!;
        const q = tri[(i + 1) % tri.length]!;
        if (p.z >= NEAR) out.push(p);
        if (p.z >= NEAR !== q.z >= NEAR) {
          const t = (NEAR - p.z) / (q.z - p.z);
          out.push({
            x: p.x + (q.x - p.x) * t,
            y: p.y + (q.y - p.y) * t,
            z: NEAR,
            u: p.u + (q.u - p.u) * t,
            v: p.v + (q.v - p.v) * t,
            r: p.r + (q.r - p.r) * t,
            g: p.g + (q.g - p.g) * t,
            b: p.b + (q.b - p.b) * t,
          });
        }
      }
      poly = out;
    }
    for (let i = 1; i + 1 < poly.length; i += 1) this.raster(poly[0]!, poly[i]!, poly[i + 1]!, mat);
  }

  private raster(a: CV, b: CV, c: CV, mat: Material): void {
    const cx = this.vp.x + this.vp.w / 2;
    const cy = this.vp.y + this.vp.h / 2;
    const f = this.focal;
    const P = [a, b, c].map((p) => {
      const iz = 1 / p.z;
      return { sx: cx + p.x * iz * f, sy: cy - p.y * iz * f, iz, u: p.u * iz, v: p.v * iz, r: p.r * iz, g: p.g * iz, b: p.b * iz };
    });
    const [p0, p1, p2] = P as [(typeof P)[0], (typeof P)[0], (typeof P)[0]];
    const area = (p1.sx - p0.sx) * (p2.sy - p0.sy) - (p1.sy - p0.sy) * (p2.sx - p0.sx);
    if (Math.abs(area) < 1e-9) return;
    const minX = Math.max(this.vp.x, Math.floor(Math.min(p0.sx, p1.sx, p2.sx)));
    const maxX = Math.min(this.vp.x + this.vp.w - 1, Math.ceil(Math.max(p0.sx, p1.sx, p2.sx)));
    const minY = Math.max(this.vp.y, Math.floor(Math.min(p0.sy, p1.sy, p2.sy)));
    const maxY = Math.min(this.vp.y + this.vp.h - 1, Math.ceil(Math.max(p0.sy, p1.sy, p2.sy)));
    if (minX > maxX || minY > maxY) return;
    const inv = 1 / area;
    const tex = mat.tex;
    const base = mat.color ?? [255, 0, 255];
    const fog = this.fog;
    const eps = -1e-4;
    for (let y = minY; y <= maxY; y += 1) {
      const py = y + 0.5;
      for (let x = minX; x <= maxX; x += 1) {
        const px = x + 0.5;
        const w0 = ((p1.sx - px) * (p2.sy - py) - (p1.sy - py) * (p2.sx - px)) * inv;
        const w1 = ((p2.sx - px) * (p0.sy - py) - (p2.sy - py) * (p0.sx - px)) * inv;
        const w2 = 1 - w0 - w1;
        if (w0 < eps || w1 < eps || w2 < eps) continue;
        const iz = w0 * p0.iz + w1 * p1.iz + w2 * p2.iz;
        const di = y * this.width + x;
        if (iz <= this.depth[di]!) continue;
        const z = 1 / iz;
        let r: number;
        let g: number;
        let bl: number;
        if (tex) {
          const u = (w0 * p0.u + w1 * p1.u + w2 * p2.u) * z;
          const v = (w0 * p0.v + w1 * p1.v + w2 * p2.v) * z;
          const tx = Math.min(tex.w - 1, Math.max(0, Math.floor(u * tex.w)));
          const ty = Math.min(tex.h - 1, Math.max(0, Math.floor(v * tex.h)));
          const ti = (ty * tex.w + tx) * 4;
          if (tex.data[ti + 3]! < 128) continue;
          r = tex.data[ti]!;
          g = tex.data[ti + 1]!;
          bl = tex.data[ti + 2]!;
        } else {
          [r, g, bl] = base;
        }
        if (!mat.emissive) {
          const t = BAYER[(y & 3) * 4 + (x & 3)]!;
          const lr = (w0 * p0.r + w1 * p1.r + w2 * p2.r) * z;
          const lg = (w0 * p0.g + w1 * p1.g + w2 * p2.g) * z;
          const lb = (w0 * p0.b + w1 * p1.b + w2 * p2.b) * z;
          r *= Math.floor(lr * LEVELS + t) / LEVELS;
          g *= Math.floor(lg * LEVELS + t) / LEVELS;
          bl *= Math.floor(lb * LEVELS + t) / LEVELS;
        }
        if (fog) {
          const k = Math.min(1, Math.max(0, (z - fog.near) / (fog.far - fog.near)));
          r += (fog.color[0] - r) * k;
          g += (fog.color[1] - g) * k;
          bl += (fog.color[2] - bl) * k;
        }
        this.depth[di] = iz;
        const pi = di * 4;
        this.pixels[pi] = r;
        this.pixels[pi + 1] = g;
        this.pixels[pi + 2] = bl;
        this.pixels[pi + 3] = 255;
      }
    }
  }
}
