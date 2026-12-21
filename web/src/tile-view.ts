import { checkTile } from './tile';

export interface TileViewState {
  changed: boolean;
  matched: boolean;
  rgb: number[];
  expected: string;
  actual: string;
  buttonLabel: string;
  statusText: string;
  canvasLabel: string;
}

export function tileState(changed: boolean): TileViewState {
  const { rgb, expected, actual } = checkTile(changed);
  const matched = actual === expected;
  return {
    changed,
    matched,
    rgb,
    expected,
    actual,
    buttonLabel: changed ? 'Reset and verify' : 'Change one pixel',
    statusText: matched
      ? 'Match. These pixels reproduce the published Poseidon commitment.'
      : 'Rejected. One changed pixel gives a different Poseidon commitment.',
    canvasLabel: changed
      ? 'Enlarged center tile of NASA AS11-40-5903 preview, one pixel changed'
      : 'Enlarged center tile of NASA AS11-40-5903 preview, unchanged',
  };
}

interface TileBinding {
  container: HTMLElement;
  canvas: HTMLCanvasElement;
  context: CanvasRenderingContext2D;
  button: HTMLButtonElement;
  result: HTMLElement;
  expected: HTMLElement | null;
  actual: HTMLElement | null;
}

export interface TileController {
  setChanged(changed: boolean): void;
  isChanged(): boolean;
}

function drawRgb(context: CanvasRenderingContext2D, rgb: readonly number[]): void {
  const image = context.createImageData(16, 9);
  for (let i = 0; i < rgb.length; i++) {
    const offset = Math.floor(i / 3) * 4;
    image.data[offset + (i % 3)] = rgb[i]!;
    image.data[offset + 3] = 255;
  }
  context.putImageData(image, 0, 0);
}

export function mountTileDemos(root: ParentNode = document): TileController {
  const bindings: TileBinding[] = [];
  for (const container of Array.from(root.querySelectorAll<HTMLElement>('[data-tile-demo]'))) {
    const canvas = container.querySelector<HTMLCanvasElement>('[data-tile-canvas]');
    const context = canvas?.getContext('2d');
    const button = container.querySelector<HTMLButtonElement>('[data-tile-toggle]');
    const result = container.querySelector<HTMLElement>('[data-tile-result]');
    if (!canvas || !context || !button || !result) continue;
    bindings.push({
      container,
      canvas,
      context,
      button,
      result,
      expected: container.querySelector<HTMLElement>('[data-tile-expected]'),
      actual: container.querySelector<HTMLElement>('[data-tile-actual]'),
    });
  }

  let changed = false;

  function render(next: boolean): void {
    changed = next;
    const state = tileState(changed);
    const tone = state.matched ? 'match' : 'rejected';
    for (const b of bindings) {
      drawRgb(b.context, state.rgb);
      b.container.dataset.state = tone;
      b.canvas.setAttribute('aria-label', state.canvasLabel);
      b.result.textContent = state.statusText;
      b.result.dataset.state = tone;
      b.button.textContent = state.buttonLabel;
      b.button.setAttribute('aria-pressed', String(state.changed));
      if (b.expected) b.expected.textContent = state.expected;
      if (b.actual) b.actual.textContent = state.actual;
    }
  }

  for (const b of bindings) {
    b.button.addEventListener('click', () => render(!changed));
  }
  render(false);

  return {
    setChanged(next: boolean) {
      if (next !== changed) render(next);
    },
    isChanged: () => changed,
  };
}
