// Tests for hash routing, keyboard step boundaries, and the shared tile-demo view state.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseRoute, stepTarget } from '../src/route';
import { mountTileDemos, tileState } from '../src/tile-view';

function fakeTileContainer(withCommitments: boolean) {
  const attrs = new Map<string, string>();
  const btnAttrs = new Map<string, string>();
  const clicks: (() => void)[] = [];
  let putData: Uint8ClampedArray | null = null;
  const canvas = {
    getContext: () => ({
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: (img: { data: Uint8ClampedArray }) => {
        putData = img.data;
      },
    }),
    setAttribute: (k: string, v: string) => attrs.set(k, v),
  };
  const button = {
    textContent: '',
    setAttribute: (k: string, v: string) => btnAttrs.set(k, v),
    addEventListener: (ev: string, fn: () => void) => {
      if (ev === 'click') clicks.push(fn);
    },
    click: () => clicks.forEach((fn) => fn()),
  };
  const result = { textContent: '', dataset: {} as Record<string, string> };
  const expected = withCommitments ? { textContent: '' } : null;
  const actual = withCommitments ? { textContent: '' } : null;
  const selectors: Record<string, unknown> = {
    '[data-tile-canvas]': canvas,
    '[data-tile-toggle]': button,
    '[data-tile-result]': result,
    '[data-tile-expected]': expected,
    '[data-tile-actual]': actual,
  };
  return {
    container: {
      dataset: {} as Record<string, string>,
      querySelector: (sel: string) => selectors[sel] ?? null,
    },
    button,
    result,
    expected,
    actual,
    canvasAttrs: attrs,
    btnAttrs,
    getPutData: () => putData,
  };
}

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const storyCss = readFileSync(new URL('../src/story/story.css', import.meta.url), 'utf8');

describe('hash routing and keyboard boundaries', () => {
  it('routes #proof and proof-internal anchors to the proof view', () => {
    expect(parseRoute('#proof', 9)).toEqual({ view: 'proof' });
    expect(parseRoute('#c-limits', 9, true)).toEqual({ view: 'proof' });
  });

  it('routes #scene-N to clamped 0-based scene indices and defaults unknown hashes to scene 0', () => {
    expect(parseRoute('#scene-9', 9)).toEqual({ view: 'story', scene: 8 });
    expect(parseRoute('#scene-1', 9)).toEqual({ view: 'story', scene: 0 });
    expect(parseRoute('#scene-0', 9)).toEqual({ view: 'story', scene: 0 });
    expect(parseRoute('#scene-99', 9)).toEqual({ view: 'story', scene: 8 });
    expect(parseRoute('', 9)).toEqual({ view: 'story', scene: 0 });
    expect(parseRoute('#unknown', 9, false)).toEqual({ view: 'story', scene: 0 });
  });

  it('stops keyboard stepping at the first and last scenes instead of reloading them', () => {
    expect(stepTarget(0, -1, 9)).toBeNull();
    expect(stepTarget(0, 1, 9)).toBe(1);
    expect(stepTarget(8, -1, 9)).toBe(7);
    expect(stepTarget(8, 1, 9)).toBeNull();
  });
});

describe('tile demo state and comic ending accessibility', () => {
  it('computes real Poseidon match, rejection on one flipped pixel, and clean reset', () => {
    const initial = tileState(false);
    expect(initial.matched).toBe(true);
    expect(initial.buttonLabel).toBe('Change one pixel');
    expect(initial.statusText).toMatch(/match/i);
    expect(initial.statusText).toMatch(/Poseidon/i);

    const changed = tileState(true);
    expect(changed.matched).toBe(false);
    expect(changed.actual).not.toBe(changed.expected);
    expect(changed.buttonLabel).toBe('Reset and verify');
    expect(changed.statusText).toMatch(/rejected/i);
    expect(changed.statusText).toMatch(/Poseidon/i);

    const reset = tileState(false);
    expect(reset.matched).toBe(true);
    expect(reset.actual).toBe(initial.expected);
    expect(reset.buttonLabel).toBe('Change one pixel');
  });

  it('mounts and syncs both comic-ending and proof tile demos across flip and reset', () => {
    const ending = fakeTileContainer(false);
    const proof = fakeTileContainer(true);
    const root = {
      querySelectorAll: () => [ending.container, proof.container],
    } as unknown as ParentNode;

    const controller = mountTileDemos(root);
    expect(controller.isChanged()).toBe(false);
    expect(ending.button.textContent).toBe('Change one pixel');
    expect(ending.btnAttrs.get('aria-pressed')).toBe('false');
    expect(ending.result.dataset.state).toBe('match');
    expect(proof.expected!.textContent).toBe(proof.actual!.textContent);
    const baseCenterRed = ending.getPutData()![(4 * 16 + 8) * 4];

    // Clicking in the comic ending flips one pixel and syncs both views.
    ending.button.click();
    expect(controller.isChanged()).toBe(true);
    expect(ending.button.textContent).toBe('Reset and verify');
    expect(proof.button.textContent).toBe('Reset and verify');
    expect(ending.btnAttrs.get('aria-pressed')).toBe('true');
    expect(ending.result.dataset.state).toBe('rejected');
    expect(ending.container.dataset.state).toBe('rejected');
    expect(ending.canvasAttrs.get('aria-label')).toMatch(/one pixel changed/i);
    expect(proof.actual!.textContent).not.toBe(proof.expected!.textContent);
    expect(ending.getPutData()![(4 * 16 + 8) * 4]).toBe(255 - baseCenterRed!);

    // Resetting restores the pixel and matching commitment.
    ending.button.click();
    expect(controller.isChanged()).toBe(false);
    expect(ending.button.textContent).toBe('Change one pixel');
    expect(ending.result.dataset.state).toBe('match');
    expect(proof.actual!.textContent).toBe(proof.expected!.textContent);
    expect(ending.getPutData()![(4 * 16 + 8) * 4]).toBe(baseCenterRed);

    // Programmatic reset (used on Replay) restores initial state cleanly.
    proof.button.click();
    expect(controller.isChanged()).toBe(true);
    controller.setChanged(false);
    expect(controller.isChanged()).toBe(false);
    expect(ending.result.dataset.state).toBe('match');
  });

  it('exposes Change one pixel directly inside the comic ending without details or counters', () => {
    const endingMatch = /<div class="ending" id="ending"[\s\S]*?<\/div>\s*<\/section>/.exec(html);
    expect(endingMatch, '#ending section missing').not.toBeNull();
    const ending = endingMatch![0];

    expect(ending).toContain('data-tile-demo');
    expect(ending).toContain('id="story-tile"');
    expect(ending).toContain('id="story-tile-toggle"');
    expect(ending).toContain('Change one pixel');
    expect(ending).toContain('id="story-tile-result"');
    expect(ending).toContain('role="status"');
    // Keeps payment CTA and controls right in the ending.
    expect(ending).toContain('id="ending-verify"');
    expect(ending).toContain('id="replay"');
    // Preserves NASA vs rescue and local Poseidon vs 225 off-chain proofs distinctions.
    expect(ending).toMatch(/AS11-40-5903/);
    expect(ending).toMatch(/rescue/i);
    expect(ending).toMatch(/Poseidon/i);
    expect(ending).toMatch(/225 off-chain/i);
    expect(ending).toMatch(/not Stellar/i);
    // Avoids details dumps and counters inside the comic ending.
    expect(ending).not.toContain('<details');
    expect(ending).not.toMatch(/\d+\/\d+/);
  });

  it('places the payment verification summary before the tile demo on #proof and preserves back navigation', () => {
    const proofIdx = html.indexOf('id="proof-view"');
    const summaryIdx = html.indexOf('class="proof-summary"', proofIdx);
    const tileIdx = html.indexOf('class="tile-demo"', proofIdx);
    expect(summaryIdx).toBeGreaterThan(proofIdx);
    expect(tileIdx).toBeGreaterThan(summaryIdx);
    expect(html).toContain('id="back-to-story"');
  });

  it('prevents 375px horizontal overflow in comic container and story navigation', () => {
    expect(storyCss).toMatch(/\.comic\s*\{[^}]*max-width:\s*min\(100%/);
    expect(storyCss).toMatch(/\.story-nav[\s\S]*flex-wrap:\s*wrap/);
  });
});
