// Tests for hash routing, keyboard step boundaries, the tile demo and the refund attempt that closes the comic.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { saleA, saleB } from '../src/hd-replay';
import { parseRoute, stepTarget } from '../src/route';
import { mountRefund, REFUND_ANSWERS } from '../src/story/refund';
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

  it('closes the comic on a refund attempt, without details or counters', () => {
    const endingMatch = /<div class="ending" id="ending"[\s\S]*?<\/div>\s*<\/section>/.exec(html);
    expect(endingMatch, '#ending section missing').not.toBeNull();
    const ending = endingMatch![0];

    expect(ending).toContain('data-refund="before"');
    expect(ending).toContain('data-refund="after"');
    expect(ending).toContain('role="status"');
    // The pixel check already happened in scene 5; it stays on #proof only.
    expect(ending).not.toContain('data-tile-demo');
    // Keeps payment CTA and controls right in the ending.
    expect(ending).toContain('id="ending-verify"');
    expect(ending).toContain('id="replay"');
    // Says what is replayed: a simulated refusal and a recorded refund.
    expect(ending).toMatch(/replayed from two testnet sales/i);
    expect(ending).toMatch(/refusal was a read-only simulation/i);
    expect(ending).toMatch(/refund is a recorded transaction/i);
    // Avoids details dumps and counters inside the comic ending.
    expect(ending).not.toContain('<details');
    expect(ending).not.toMatch(/\d+\/\d+/);
  });

  it('refuses the refund before the deadline and links the recorded one after it', () => {
    const { before, after } = REFUND_ANSWERS;
    expect(before.step.status).toBe('REFUSED_IN_SIMULATION');
    expect(before.step.hash).toBeUndefined();
    expect(before.step.ledger).toBeLessThan(saleA.claimDeadline);
    expect(before.text).toMatch(/still has time to collect/i);
    expect(after.step.status).toBe('SUCCESS');
    expect(after.step.href).toContain(after.step.hash!);
    expect(after.step.ledger).toBeGreaterThan(saleB.claimDeadline);
    expect(after.text).toMatch(/separate sale/i);

    const click = new Map<string, () => void>();
    const pressed = new Map<string, string>();
    const buttons = ['before', 'after'].map((moment) => ({
      dataset: { refund: moment },
      setAttribute: (_: string, v: string) => pressed.set(moment, v),
      addEventListener: (_: string, fn: () => void) => click.set(moment, fn),
    }));
    let shown: unknown[] = [];
    const result = {
      hidden: true,
      dataset: {} as Record<string, string>,
      replaceChildren: (...nodes: unknown[]) => (shown = nodes),
      append: (...nodes: unknown[]) => shown.push(...nodes),
    };
    vi.stubGlobal('document', { createElement: (tag: string) => ({ tag }) });
    const reset = mountRefund({ querySelector: () => result, querySelectorAll: () => buttons } as unknown as HTMLElement);

    click.get('before')!();
    expect(result.hidden).toBe(false);
    expect(shown[0]).toMatchObject({ tag: 'strong', textContent: 'Refused.' });
    expect(shown.some((n) => (n as { tag?: string }).tag === 'a')).toBe(false);

    click.get('after')!();
    expect(shown[0]).toMatchObject({ textContent: 'Refunded.' });
    expect(shown.at(-1)).toMatchObject({ tag: 'a', href: after.step.href });
    expect([pressed.get('before'), pressed.get('after')]).toEqual(['false', 'true']);

    reset();
    expect(result.hidden).toBe(true);
    expect(pressed.get('after')).toBe('false');
    vi.unstubAllGlobals();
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
