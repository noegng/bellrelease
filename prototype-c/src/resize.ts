/** Exact 2×2 integer average (floor), the relation proven by the existing `resize_2x2_bound` circuit. */
export function resize2x2(rgb: Uint8Array, width: number, height: number): Uint8Array {
  const ow = width >> 1;
  const oh = height >> 1;
  const out = new Uint8Array(ow * oh * 3);
  const at = (x: number, y: number, c: number) => rgb[(y * width + x) * 3 + c]!;
  for (let y = 0; y < oh; y++) {
    for (let x = 0; x < ow; x++) {
      for (let c = 0; c < 3; c++) {
        const sum = at(2 * x, 2 * y, c) + at(2 * x + 1, 2 * y, c) + at(2 * x, 2 * y + 1, c) + at(2 * x + 1, 2 * y + 1, c);
        out[(y * ow + x) * 3 + c] = sum >> 2;
      }
    }
  }
  return out;
}
