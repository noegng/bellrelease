// The 60-second story "Hold the front page": its words, its order and what it may promise.
import { describe, expect, it } from 'vitest';
import { SCENES } from '../src/story/script';

const texts = SCENES.flatMap((s) => [
  s.title,
  s.caption,
  s.alt,
  ...s.bubbles.map((b) => b.text),
  ...(s.actions ?? []).flatMap((a) => [a.label, a.done, a.hint]),
]);

const actScene = (key: string): number => SCENES.findIndex((s) => s.actions?.some((a) => a.key === key));

describe('Hold the front page', () => {
  it('opens on the blank front page and closes on the same page, printed with Amara’s credit', () => {
    expect(SCENES[0]!.title).toBe('Hold the front page');
    expect(SCENES[0]!.alt).toMatch(/blank/i);
    expect(SCENES.at(-1)!.alt).toMatch(/same front page/i);
    expect(SCENES.at(-1)!.alt).toMatch(/Photo: Amara/);
  });

  it('plays in about sixty seconds', () => {
    const total = SCENES.reduce((sum, s) => sum + s.length, 0);
    expect(total).toBeGreaterThanOrEqual(52);
    expect(total).toBeLessThanOrEqual(66);
  });

  it('keeps numbers out of the story: they belong to the proof', () => {
    for (const t of texts) expect(t, t).not.toMatch(/\d/);
  });

  it('keeps dialogue very short', () => {
    for (const s of SCENES) for (const b of s.bubbles) expect(b.text.split(/\s+/).length, b.text).toBeLessThanOrEqual(6);
    for (const s of SCENES) expect(s.caption.split(/\s+/).length, s.caption).toBeLessThanOrEqual(36);
  });

  it('makes no absolute or post-quantum promise', () => {
    for (const t of texts) expect(t, t).not.toMatch(/quantum|guarantee|impossible|always|forever|cannot fail|100%/i);
  });

  it('lets the reader act: the agency checks then locks, Amara reserves before releasing', () => {
    const check = actScene('check');
    const reserve = actScene('reserve');
    const release = actScene('release');
    expect(check).toBeGreaterThan(0);
    expect(SCENES[check]!.actions!.find((a) => a.key === 'lock')!.requires).toBe('check');
    expect(reserve).toBeGreaterThan(check);
    expect(release).toBeGreaterThan(reserve);
    expect(SCENES[release]!.actions!.find((a) => a.key === 'release')!.hold).toBe(true);
    // Reserving never hands over the secret.
    expect(SCENES[reserve]!.caption).toMatch(/without (revealing|giving)/i);
  });

  it('shows payment and decryption on one double page, right after the release', () => {
    const release = actScene('release');
    const spread = SCENES[release + 1]!;
    expect(spread.alt).toMatch(/payment received/i);
    expect(spread.alt).toMatch(/decrypt/i);
  });

  it('describes every scene for screen readers, dialogue included', () => {
    for (const s of SCENES) {
      expect(s.alt.length).toBeGreaterThan(40);
      for (const b of s.bubbles) expect(s.alt).toContain(b.text);
    }
  });
});
