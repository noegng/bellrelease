// Where does a native tile proof spend its time? Witness program alone, then the native prover fed with
// already-built inputs, on real Aldrin tiles with fresh secrets (nothing written to disk).
//   node scripts/hd-profile.ts [tiles=6]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { wtns } from 'snarkjs';
import { startNativeProver } from '../src/hd/native.ts';
import { manifestRoot, networkId, saleBinding, sealHd, tilePublic, tileWitness } from '../src/hd/sale.ts';
import { tileCount, type HdGeometry } from '../src/hd/tiles.ts';
import { decodePngRgb } from '../src/png.ts';
import { BUILD_DIR, OUT_DIR } from '../src/paths.ts';
import { PASSPHRASE } from '../src/testnet.ts';
import { createZkcp } from '../src/zkcp.ts';

const n = Number(process.argv[2] ?? 6);
const dir = join(BUILD_DIR, 'zkcp_tile_128x72');
const wasm = join(dir, 'zkcp_tile_128x72_js', 'zkcp_tile_128x72.wasm');
// First row of the photo (15 tiles of 128×72): same tiles as the full image, cheaper to seal.
const G: HdGeometry = { width: 1920, height: 72, tileW: 128, tileH: 72, logBlock: 3 };
const rgb = decodePngRgb(readFileSync(join(OUT_DIR, 'hd', 'aldrin-1920x1080.png'))).rgb.subarray(0, 1920 * 72 * 3);
const z = await createZkcp();
let t = performance.now();
const lap = (label: string, count = 1) => {
  const now = performance.now();
  console.log(`${label.padEnd(34)} ${((now - t) / 1000 / count).toFixed(3)} s${count > 1 ? ' each' : ''}`);
  t = now;
};
const sealed = sealHd(z, rgb, G, z.newKeyPair().pk);
lap(`seal ${tileCount(G)} tiles`);
const publics = Array.from({ length: tileCount(G) }, (_, i) => tilePublic(z, rgb, sealed, i));
lap(`commitments of ${tileCount(G)} tiles`);
const binding = saleBinding(networkId(PASSPHRASE), 1n, manifestRoot(sealed, publics));
const inputs = Array.from({ length: n }, (_, i) => tileWitness(z, rgb, sealed, i, binding, publics[i]));
lap('witness inputs', n);
const wasmMem = { type: 'mem' as const, data: readFileSync(wasm) };
for (const input of inputs.slice(0, 3)) await wtns.calculate(input, wasmMem, { type: 'mem' });
lap('circom witness (alone)', 3);
const prover = await startNativeProver({ wasm, zkey: join(dir, 'zkcp_tile_128x72_final.zkey') });
lap('native prover start (zkey load)');
await Promise.all(inputs.map((input) => prover.prove(input)));
lap('witness + native proof, pipelined', n);
prover.close();
process.exit(0);
