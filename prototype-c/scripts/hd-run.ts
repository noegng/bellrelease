// HD run on a real 1920×1080 photo, with fresh secrets and measured time and memory:
//   agency keygen → seller seals 225 tiles under one release secret → proves every tile (child processes)
//   → agency verifies the whole offer before funding (+ refusals on the real offer)
//   → keySecret revealed (as `claim` would publish it) → agency decrypts and compares every byte.
// No chain here: see RAPPORT-HD.md §5 for the Soroban integration and its limits.
//   HD_CONCURRENCY=3 HD_PHOTO=out/hd/aldrin-1920x1080.png node scripts/hd-run.ts
import { fork, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Groth16ProofJson } from 'snarkjs';
import { loadScenario, offerBinding } from '../src/binding.ts';
import { openHdOffer, verifyHdOffer, type HdExpect } from '../src/hd/buyer.ts';
import { createHdOffer, type HdOffer, type TileProver } from '../src/hd/offer.ts';
import { HD_1080P } from '../src/hd/tiles.ts';
import { decodePngRgb } from '../src/png.ts';
import { BUILD_DIR, FIXTURES_DIR, OUT_DIR, PROTO_ROOT } from '../src/paths.ts';
import { createZkcp } from '../src/zkcp.ts';
import { encodePng } from '../../scripts/lib/png.ts';

const photo = process.env.HD_PHOTO ?? join(OUT_DIR, 'hd', 'aldrin-1920x1080.png');
if (!existsSync(photo)) throw new Error('run `pnpm hd:photo` first, or set HD_PHOTO to a 1920×1080 RGB PNG');
const concurrency = Number(process.env.HD_CONCURRENCY ?? 3);
const circuitDir = join(BUILD_DIR, 'zkcp_tile_128x72');
const wasm = join(circuitDir, 'zkcp_tile_128x72_js', 'zkcp_tile_128x72.wasm');
const zkey = join(circuitDir, 'zkcp_tile_128x72_final.zkey');
const vkey = JSON.parse(readFileSync(join(FIXTURES_DIR, 'hd-vkey.json'), 'utf8'));
const dir = join(OUT_DIR, 'hd');
mkdirSync(dir, { recursive: true });
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const secs = (t0: number) => +((performance.now() - t0) / 1000).toFixed(2);
const mib = () => Math.round(process.resourceUsage().maxRSS / 1024);

const png = readFileSync(photo);
const { rgb, width, height } = decodePngRgb(png);
if (width !== HD_1080P.width || height !== HD_1080P.height) throw new Error(`expected 1920×1080, got ${width}×${height}`);
const report: Record<string, unknown> = {
  date: new Date().toISOString(),
  photo: { pngSha256: sha(png), rgbSha256: sha(rgb), width, height },
  geometry: HD_1080P,
  concurrency,
};

const z = await createZkcp();
const terms = loadScenario();
const binding = offerBinding(terms);

// 1. Agency key pair: only the public key goes to the seller.
const agency = z.newKeyPair();

// 2. Seller: one child process per concurrent proof.
type Proved = { index: number; proof: Groth16ProofJson; publicSignals: string[]; ms: number; maxRssMiB: number };
const children: ChildProcess[] = Array.from({ length: concurrency }, () => fork(join(PROTO_ROOT, 'scripts/hd-prove-worker.ts'), [wasm, zkey]));
const idle = [...children];
const waiting: ((c: ChildProcess) => void)[] = [];
const acquire = () => idle.pop() ?? new Promise<ChildProcess>((r) => waiting.push(r));
const release = (c: ChildProcess) => (waiting.length ? waiting.shift()!(c) : idle.push(c));
const tileMs: number[] = [];
let workerPeakMiB = 0;
const prove: TileProver = async (input, index) => {
  const child = await acquire();
  try {
    const r = await new Promise<Proved>((resolve, reject) => {
      child.once('message', (m) => resolve(m as Proved));
      child.once('exit', (code) => reject(new Error(`prover exited (${code}) on tile ${index}`)));
      child.send({ index, input });
    });
    child.removeAllListeners('exit');
    tileMs.push(r.ms);
    workerPeakMiB = Math.max(workerPeakMiB, r.maxRssMiB);
    if (tileMs.length % 25 === 0) console.log(`${tileMs.length}/225 tiles proven`);
    return r;
  } finally {
    release(child);
  }
};

let t0 = performance.now();
const { offer, preview, keySecret } = await createHdOffer(z, rgb, HD_1080P, agency.pk, binding, { prove, concurrency });
for (const c of children) c.disconnect();
const sorted = [...tileMs].sort((a, b) => a - b);
report.prove = {
  wallSeconds: secs(t0),
  tileSeconds: {
    min: +(sorted[0]! / 1000).toFixed(2),
    median: +(sorted[sorted.length >> 1]! / 1000).toFixed(2),
    max: +(sorted.at(-1)! / 1000).toFixed(2),
  },
  workerPeakRssMiB: workerPeakMiB,
  parentPeakRssMiB: mib(),
};
const offerPath = join(dir, 'offer.json');
writeFileSync(offerPath, JSON.stringify(offer));
writeFileSync(join(dir, 'preview-240x135.png'), encodePng(240, 135, preview));
report.offer = {
  bytes: statSync(offerPath).size,
  manifestRoot: offer.manifestRoot,
  keyLock: offer.keyLock,
  previewSha256: sha(preview),
};

// 3. Agency, before funding: whole-offer verification, then refusals on the same real offer.
const expect: HdExpect = { buyerPk: agency.pk, offerBinding: binding, geometry: HD_1080P, preview };
t0 = performance.now();
const check = await verifyHdOffer(z, vkey, offer, expect);
report.verifySeconds = secs(t0);
if (!check.ok) throw new Error(`offer rejected: ${check.reason}`);
const reason = async (o: HdOffer, e = expect) => {
  const r = await verifyHdOffer(z, vkey, o, e);
  return r.ok ? 'ok' : r.reason;
};
const tiles = offer.tiles;
const swapped = [...tiles];
[swapped[17], swapped[18]] = [swapped[18]!, swapped[17]!];
const ct = [...tiles[100]!.ciphertext];
ct[0] = (BigInt(ct[0]!) + 1n).toString();
const retouched = new Uint8Array(preview);
const px = (60 * 240 + 120) * 3;
retouched[px] = preview[px]! ^ 1;
report.refusals = {
  swappedTiles17and18: await reason({ ...offer, tiles: swapped }),
  omittedLastTile: await reason({ ...offer, tiles: tiles.slice(0, -1) }),
  duplicatedTile: await reason({ ...offer, tiles: tiles.map((t, i) => (i === 200 ? tiles[199]! : t)) }),
  alteredCiphertextTile100: await reason({ ...offer, tiles: tiles.map((t, i) => (i === 100 ? { ...t, ciphertext: ct } : t)) }),
  previewOnePixelChanged: await reason(offer, { ...expect, preview: retouched }),
  otherAgency: await reason(offer, { ...expect, buyerPk: z.newKeyPair().pk }),
  otherTerms: await reason(offer, { ...expect, offerBinding: offerBinding({ ...terms, amount: terms.amount + 1n }) }),
};

// 4. Reveal (the value `claim` publishes) → decryption by the agency only.
t0 = performance.now();
const recovered = openHdOffer(z, offer, keySecret, agency.sk);
report.decryptSeconds = secs(t0);
let otherKeyRefused = false;
try {
  openHdOffer(z, offer, keySecret, z.newKeyPair().sk);
} catch {
  otherKeyRefused = true;
}
writeFileSync(join(dir, 'decrypted-1920x1080.png'), encodePng(width, height, recovered));
report.recovered = {
  bytes: recovered.length,
  rgbSha256: sha(recovered),
  identicalRgb: Buffer.from(recovered).equals(Buffer.from(rgb)),
  otherAgencyKeyRefused: otherKeyRefused,
};
report.parentPeakRssMiB = mib();

writeFileSync(join(PROTO_ROOT, 'results', 'hd-measures.json'), JSON.stringify(report, null, 1) + '\n');
console.log(JSON.stringify(report, null, 1));
process.exit(0);
