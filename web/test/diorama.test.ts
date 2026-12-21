// The comic's 3D renderer: perspective, depth, culling and lighting, checked on its pixel buffer.
import { describe, expect, it } from 'vitest';
import { Diorama, makeTex } from '../src/story/diorama';

const px = (d: Diorama, x: number, y: number): [number, number, number, number] => {
  const i = (y * d.width + x) * 4;
  return [d.pixels[i]!, d.pixels[i + 1]!, d.pixels[i + 2]!, d.pixels[i + 3]!];
};

function scene(): Diorama {
  const d = new Diorama(64, 36);
  d.setCamera({ eye: [0, 0, 10], target: [0, 0, 0], fov: 40 });
  d.clear([0, 0, 0], [0, 0, 0]);
  return d;
}

describe('Diorama', () => {
  it('projects the target to the viewport centre and farther points closer to it', () => {
    const d = scene();
    const centre = d.project([0, 0, 0])!;
    expect(centre.x).toBeCloseTo(32, 5);
    expect(centre.y).toBeCloseTo(18, 5);
    const near = d.project([1, 1, 5])!;
    const far = d.project([1, 1, -5])!;
    expect(near.x - 32).toBeGreaterThan(far.x - 32);
    expect(near.y).toBeLessThan(18); // y up in the world, down on screen
    expect(d.project([0, 0, 20])).toBeNull(); // behind the camera
  });

  it('keeps the nearest surface with the depth buffer, whatever the drawing order', () => {
    const d = scene();
    const red = { color: [255, 0, 0] as const, emissive: true };
    const blue = { color: [0, 0, 255] as const, emissive: true };
    d.box([-1, -1, 1], [2, 2, 0.2], blue); // nearer, drawn first
    d.box([-3, -3, -2], [6, 6, 0.2], red); // farther, drawn second
    expect(px(d, 32, 18).slice(0, 3)).toEqual([0, 0, 255]);
    expect(px(d, 32, 2).slice(0, 3)).toEqual([0, 0, 0]);
    const edge = px(d, 32 + 9, 18);
    expect(edge.slice(0, 3)).toEqual([255, 0, 0]);
  });

  it('culls faces turned away from the camera unless two-sided', () => {
    const d = scene();
    const away = { color: [255, 255, 255] as const, emissive: true };
    // Corners ordered so the normal points to -z, away from the camera.
    d.quad([1, 1, 0], [-1, 1, 0], [-1, -1, 0], [1, -1, 0], away);
    expect(px(d, 32, 18).slice(0, 3)).toEqual([0, 0, 0]);
    d.quad([1, 1, 0], [-1, 1, 0], [-1, -1, 0], [1, -1, 0], { ...away, twoSided: true });
    expect(px(d, 32, 18).slice(0, 3)).toEqual([255, 255, 255]);
  });

  it('lights a surface facing a lamp and leaves it dark without one', () => {
    const lit = scene();
    lit.ambient = [0, 0, 0];
    lit.lights = [{ pos: [0, 0, 3], color: [1, 0.5, 0.2], range: 10 }];
    lit.box([-3, -3, -1], [6, 6, 0.5], { color: [200, 200, 200] });
    const [r, g, b] = px(lit, 32, 18);
    expect(r).toBeGreaterThan(g);
    expect(g).toBeGreaterThan(b);
    const dark = scene();
    dark.ambient = [0, 0, 0];
    dark.box([-3, -3, -1], [6, 6, 0.5], { color: [200, 200, 200] });
    expect(px(dark, 32, 18).slice(0, 3)).toEqual([0, 0, 0]);
  });

  it('maps textures and skips transparent texels', () => {
    const d = scene();
    const tex = makeTex(2, 1);
    tex.data.set([0, 255, 0, 255, 0, 0, 0, 0]); // left green, right transparent
    d.box([-4, -4, -3], [8, 8, 0.2], { color: [255, 0, 0], emissive: true });
    d.quad([-2, 1, 0], [2, 1, 0], [2, -1, 0], [-2, -1, 0], { tex, emissive: true });
    expect(px(d, 32 - 4, 18).slice(0, 3)).toEqual([0, 255, 0]);
    expect(px(d, 32 + 4, 18).slice(0, 3)).toEqual([255, 0, 0]);
  });

  it('draws only inside its viewport', () => {
    const d = new Diorama(64, 36);
    d.clear([0, 0, 0], [0, 0, 0]);
    d.setViewport(0, 0, 32, 36);
    d.setCamera({ eye: [0, 0, 10], target: [0, 0, 0], fov: 40 });
    d.clear([9, 9, 9], [9, 9, 9]);
    d.box([-50, -50, -1], [100, 100, 0.2], { color: [255, 255, 255], emissive: true });
    expect(px(d, 10, 18).slice(0, 3)).toEqual([255, 255, 255]);
    expect(px(d, 50, 18).slice(0, 3)).toEqual([0, 0, 0]);
    expect(d.project([0, 0, 0])!.x).toBeCloseTo(16, 5);
  });
});
