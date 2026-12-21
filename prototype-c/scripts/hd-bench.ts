// Throughput of the tile prover on real Aldrin tiles (the first row of the 1920×1080 photo), fresh secrets,
// for one pool configuration. Same circuit, same zkey, every proof checked with the verification key.
//   HD_PROVER=native|cached|legacy HD_CONCURRENCY=1 HD_THREADS=10 HD_IN_FLIGHT=2 HD_BENCH_TILES=8 node scripts/hd-bench.ts
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { groth16 } from 'snarkjs';
import { loadScenario, offerBinding } from '../src/binding.ts';
import { createHdOffer } from '../src/hd/offer.ts';
import { poolConcurrency, poolFromEnv, startPool } from '../src/hd/pool.ts';
import { networkId } from '../src/hd/sale.ts';
import { PASSPHRASE } from '../src/testnet.ts';
import type { HdGeometry } from '../src/hd/tiles.ts';
import { decodePngRgb } from '../src/png.ts';
import { BUILD_DIR, FIXTURES_DIR, OUT_DIR } from '../src/paths.ts';
import { createZkcp } from '../src/zkcp.ts';

const tiles = Number(process.env.HD_BENCH_TILES ?? 8);
const dir = join(BUILD_DIR, 'zkcp_tile_128x72');
const opts = poolFromEnv(join(dir, 'zkcp_tile_128x72_js', 'zkcp_tile_128x72.wasm'), join(dir, 'zkcp_tile_128x72_final.zkey'));
const photo = decodePngRgb(readFileSync(process.env.HD_PHOTO ?? join(OUT_DIR, 'hd', 'aldrin-1920x1080.png')));
if (!(tiles >= 1 && tiles <= 15)) throw new Error('HD_BENCH_TILES: 1 to 15 tiles of the first row');
// The first `tiles` tiles of the photo's first row, as an image of their own.
const geometry: HdGeometry = { width: 128 * tiles, height: 72, tileW: 128, tileH: 72, logBlock: 3 };
const rgb = new Uint8Array(geometry.width * geometry.height * 3);
for (let y = 0; y < 72; y++) rgb.set(photo.rgb.subarray(y * 1920 * 3, (y * 1920 + geometry.width) * 3), y * geometry.width * 3);
const z = await createZkcp();
const pool = await startPool(opts);
const t0 = performance.now();
const { offer } = await createHdOffer(z, rgb, geometry, z.newKeyPair().pk, networkId(PASSPHRASE), offerBinding(loadScenario()), {
  prove: pool.prove,
  concurrency: poolConcurrency(opts),
});
const wall = (performance.now() - t0) / 1000;
pool.close();
const vkey = JSON.parse(readFileSync(join(FIXTURES_DIR, 'hd-vkey.json'), 'utf8'));
const proven = offer.tiles;
const valid = (await Promise.all(proven.map((t) => groth16.verify(vkey, t.publicSignals, t.proof)))).every(Boolean);
const ms = [...pool.stats.tileMs].sort((a, b) => a - b);
console.log(
  JSON.stringify({
    config: { ...opts, wasm: undefined, zkey: undefined },
    tiles: proven.length,
    allValid: valid,
    wallSecondsIncludingSeal: +wall.toFixed(2),
    secondsPerTile: +(wall / proven.length).toFixed(2),
    tileSeconds: { min: +(ms[0]! / 1e3).toFixed(2), median: +(ms[ms.length >> 1]! / 1e3).toFixed(2), max: +(ms.at(-1)! / 1e3).toFixed(2) },
    poolPeakRssMiB: pool.stats.poolPeakRssMiB,
  }),
);
await (globalThis as { curve_bn128?: { terminate(): Promise<void> } }).curve_bn128?.terminate();
process.exit(0);
