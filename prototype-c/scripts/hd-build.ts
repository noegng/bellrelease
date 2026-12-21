// Compiles ZkcpTile(128, 72, 3), the 1920×1080 tile circuit, into build/zkcp_tile_128x72 (r1cs + wasm).
import { compileTileCircuit } from '../src/hd/circuit.ts';
import { HD_1080P } from '../src/hd/tiles.ts';

const t0 = performance.now();
const out = compileTileCircuit({ name: 'zkcp_tile_128x72', geometry: HD_1080P, r1cs: true });
console.log(JSON.stringify({ ...out, seconds: +((performance.now() - t0) / 1000).toFixed(1) }));
