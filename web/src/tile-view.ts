import { checkTile } from './tile';

const canvas = document.querySelector<HTMLCanvasElement>('#tile')!;
const context = canvas.getContext('2d')!;
const button = document.querySelector<HTMLButtonElement>('#tile-toggle')!;
const result = document.getElementById('tile-result')!;

function render(changed: boolean) {
  const { rgb, actual, expected } = checkTile(changed);
  const image = context.createImageData(16, 9);
  rgb.forEach((value, i) => {
    const offset = Math.floor(i / 3) * 4;
    image.data[offset + i % 3] = value;
    image.data[offset + 3] = 255;
  });
  context.putImageData(image, 0, 0);
  result.textContent = actual === expected
    ? 'Match. These pixels reproduce the published commitment.'
    : 'Rejected. These pixels give a different commitment.';
  document.getElementById('tile-expected')!.textContent = expected;
  document.getElementById('tile-actual')!.textContent = actual;
  button.textContent = changed ? 'Reset and verify' : 'Change one pixel';
  button.onclick = () => render(!changed);
}
render(false);
