import { poseidon16 } from 'poseidon-lite/poseidon16';
import tile from './tile.json';

// Sale A, tile index 112. The test compares this extract to the PNG and offer.
export function checkTile(changed: boolean) {
  const rgb = tile.rgb.slice();
  const red = (4 * 16 + 8) * 3;
  if (changed) rgb[red] = 255 - rgb[red]!;

  // HD_PREVIEW_DOMAIN, then 15 little-endian 31-byte slots (one padded block).
  const slots = Array<bigint>(15).fill(0n);
  rgb.forEach((value, i) => {
    const slot = Math.floor(i / 31);
    slots[slot] = slots[slot]! | (BigInt(value) << BigInt(8 * (i % 31)));
  });
  return { rgb, expected: tile.expected, actual: poseidon16([1005n, ...slots]).toString() };
}
