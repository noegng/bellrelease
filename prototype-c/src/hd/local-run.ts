// Shared local HD proof, verification, adaptive refusal and simulated-reveal runner.
// Reused by `scripts/hd-run.ts` (both default Aldrin benchmark and isolated user-photo trials) and tests.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { encodePng } from '../../../scripts/lib/png.ts';
import { loadScenario, offerBinding, type DealTerms } from '../binding.ts';
import { PROTO_ROOT } from '../paths.ts';
import { PASSPHRASE } from '../testnet.ts';
import { createZkcp, type KeyPair, type Zkcp } from '../zkcp.ts';
import { openHdOffer, verifyHdOffer, type HdExpect } from './buyer.ts';
import { NATIVE_PROVER } from './native.ts';
import { createHdOffer, type HdOffer } from './offer.ts';
import { poolConcurrency, startPool, type PoolOptions } from './pool.ts';
import type { ValidatedPhoto } from './photo.ts';
import { networkId, type HdSecrets } from './sale.ts';

export interface HdRunCliArgs {
  userMode: boolean;
  photoPath?: string;
  fit?: string;
  outDir?: string;
  checkOnly: boolean;
  help: boolean;
}

export interface LocalRunFiles {
  offerPath: string;
  previewPath: string;
  decryptedPath: string;
  reportPath: string;
}

export interface LocalRunRefusals {
  swappedTiles?: string;
  omittedLastTile: string;
  duplicatedTile?: string;
  alteredCiphertext: string;
  previewOnePixelChanged: string;
  otherAgency: string;
  otherTerms: string;
  otherNetwork: string;
}

export interface LocalRunReport {
  date: string;
  simulation: {
    localOnly: true;
    networkRequests: 0;
    stellarTransaction: false;
    simulatedSteps: string[];
    note: string;
  };
  photo: {
    pngSha256: string;
    rgbSha256: string;
    width: number;
    height: number;
    tileCount: number;
    preparedCopy?: {
      path: string;
      sourceFormat: string;
      sourceSha256: string;
      note: string;
    };
  };
  geometry: ValidatedPhoto['geometry'];
  prover: Omit<PoolOptions, 'wasm' | 'zkey'>;
  machine: { cpus: number; cpuModel?: string; memGiB: number; loadAverageAtStart: number[] };
  prove: {
    wallSeconds: number;
    tileSeconds: { min: number; median: number; max: number };
    proverPeakRssMiB: number;
    parentPeakRssMiB: number;
    loadAverageAtEnd: number[];
  };
  offer: { bytes: number; manifestRoot: string; keyLock: string; previewSha256: string };
  verifySeconds: number;
  refusals: LocalRunRefusals;
  decryptSeconds: number;
  recovered: { bytes: number; rgbSha256: string; identicalRgb: boolean; otherAgencyKeyRefused: boolean };
  parentPeakRssMiB: number;
}

export interface LocalRunOptions {
  photo: ValidatedPhoto;
  outDir: string;
  pool: PoolOptions;
  vkey: unknown;
  preparedCopy?: { path: string; sourceFormat: string; sourceSha256: string; note: string };
  z?: Zkcp;
  agency?: KeyPair;
  secrets?: HdSecrets;
  onLog?: (line: string) => void;
}

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const secs = (t0: number) => +((performance.now() - t0) / 1000).toFixed(2);
const mib = () => Math.round(process.resourceUsage().maxRSS / 1024);

export function parseHdRunArgs(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): HdRunCliArgs {
  let userMode = false;
  let photoPath: string | undefined;
  let fit: string | undefined;
  let outDir: string | undefined;
  let checkOnly = false;
  let help = false;

  const takeValue = (flag: string, next: string | undefined): string => {
    if (!next || next.startsWith('-')) throw new Error(`Valeur manquante après ${flag}`);
    return next;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    switch (arg) {
      case '--':
        break;
      case '-h':
      case '--help':
        help = true;
        break;
      case '--user':
        userMode = true;
        break;
      case '--check':
      case '--dry-run':
        checkOnly = true;
        break;
      case '--photo':
        photoPath = takeValue(arg, argv[++i]);
        userMode = true;
        break;
      case '--fit':
        fit = takeValue(arg, argv[++i]);
        break;
      case '--out':
        outDir = takeValue(arg, argv[++i]);
        break;
      default:
        if (arg.startsWith('-')) throw new Error(`Option inconnue : ${arg} (utiliser --help)`);
        if (photoPath) throw new Error(`Argument supplémentaire inattendu : ${arg}`);
        photoPath = arg;
        userMode = true;
    }
  }

  if (!photoPath && env.HD_PHOTO) {
    photoPath = env.HD_PHOTO;
    userMode = true;
  }
  if (!help && userMode && !photoPath) {
    throw new Error('Chemin de photo requis : pnpm hd:try /chemin/vers/photo.png (ou --help)');
  }
  return { userMode, photoPath, fit, outDir, checkOnly, help };
}

function hasCargo(): boolean {
  try {
    execFileSync('cargo', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

export function checkHdPrerequisites(paths: {
  wasm: string;
  zkey: string;
  vkey: string;
  mode: PoolOptions['mode'];
}): string[] {
  const missing: string[] = [];
  if (!existsSync(paths.wasm)) {
    missing.push(`Circuit HD absent (${paths.wasm}) → lancer d’abord : pnpm hd:build (Circom 2.2.3 requis)`);
  }
  if (!existsSync(paths.zkey)) {
    missing.push(`Clé de preuve HD absente (${paths.zkey}) → lancer d’abord : PTAU=/chemin/powersOfTau28_hez_final_19.ptau pnpm hd:setup`);
  }
  if (!existsSync(paths.vkey)) {
    missing.push(`Clé de vérification HD absente (${paths.vkey}) → vérifier fixtures/hd-vkey.json ou relancer pnpm hd:setup`);
  }
  if (paths.mode === 'native' && !existsSync(NATIVE_PROVER)) {
    if (!existsSync(join(PROTO_ROOT, 'prover', 'Cargo.toml')) || !hasCargo()) {
      missing.push('Prouveur natif absent et cargo indisponible → installer Rust/Cargo ou utiliser HD_PROVER=legacy');
    }
  }
  return missing;
}

function formatDuration(seconds: number): string {
  if (seconds < 90) return `${Math.round(seconds)} s`;
  const mins = seconds / 60;
  return mins < 10 ? `${mins.toFixed(1).replace('.', ',')} min` : `${Math.round(mins)} min`;
}

export function estimateRunTime(
  tiles: number,
  mode: PoolOptions['mode'],
  processes: number,
): { minSeconds: number; maxSeconds: number; label: string; ramNote: string } {
  const [lo, hi, ramNote] =
    mode === 'native'
      ? [2.3, 3.6, '≈ 1,5 Go RAM (prouveur natif) + ≈ 0,5 à 1 Go (Node)']
      : mode === 'cached'
        ? [9.0, 12.5, '≈ 6 Go RAM (snarkjs en mémoire)']
        : [
            Math.max(3, 21 / Math.max(1, processes)),
            Math.max(5, 28 / Math.max(1, processes)),
            `≈ ${(5.2 * Math.max(1, processes)).toFixed(1)} Go RAM (${processes} processus snarkjs)`,
          ];
  const overhead = 2 + tiles * 0.1;
  const minSeconds = Math.max(2, Math.round(tiles * lo + overhead));
  const maxSeconds = Math.max(minSeconds + 2, Math.round(tiles * hi + overhead * 1.5));
  return {
    minSeconds,
    maxSeconds,
    label: `≈ ${formatDuration(minSeconds)} à ${formatDuration(maxSeconds)}`,
    ramNote,
  };
}

async function buildAdaptiveRefusals(
  z: Zkcp,
  vkey: unknown,
  offer: HdOffer,
  expect: HdExpect,
  terms: DealTerms,
): Promise<LocalRunRefusals> {
  const reason = async (o: HdOffer, e = expect) => {
    const r = await verifyHdOffer(z, vkey, o, e);
    return r.ok ? 'ok' : r.reason;
  };
  const tiles = offer.tiles;
  const n = tiles.length;
  const ctIdx = Math.min(100, n - 1);
  const ct = [...tiles[ctIdx]!.ciphertext];
  ct[0] = (BigInt(ct[0]!) + 1n).toString();
  const pw = expect.geometry.width >> expect.geometry.logBlock;
  const ph = expect.geometry.height >> expect.geometry.logBlock;
  const retouched = new Uint8Array(expect.preview);
  const px = (Math.floor(ph / 2) * pw + Math.floor(pw / 2)) * 3;
  retouched[px] = expect.preview[px]! ^ 1;

  let swappedTiles: string | undefined;
  if (n >= 2) {
    const a = n > 18 ? 17 : 0;
    const b = n > 18 ? 18 : 1;
    const swapped = [...tiles];
    [swapped[a], swapped[b]] = [swapped[b]!, swapped[a]!];
    swappedTiles = await reason({ ...offer, tiles: swapped });
  }
  const omittedLastTile = await reason({ ...offer, tiles: tiles.slice(0, -1) });
  let duplicatedTile: string | undefined;
  if (n >= 2) {
    const src = n > 200 ? 199 : 0;
    const dst = n > 200 ? 200 : n - 1;
    duplicatedTile = await reason({ ...offer, tiles: tiles.map((t, i) => (i === dst ? tiles[src]! : t)) });
  }
  const alteredCiphertext = await reason({
    ...offer,
    tiles: tiles.map((t, i) => (i === ctIdx ? { ...t, ciphertext: ct } : t)),
  });
  return {
    ...(swappedTiles ? { swappedTiles } : {}),
    omittedLastTile,
    ...(duplicatedTile ? { duplicatedTile } : {}),
    alteredCiphertext,
    previewOnePixelChanged: await reason(offer, { ...expect, preview: retouched }),
    otherAgency: await reason(offer, { ...expect, buyerPk: z.newKeyPair().pk }),
    otherTerms: await reason(offer, { ...expect, offerBinding: offerBinding({ ...terms, amount: terms.amount + 1n }) }),
    otherNetwork: await reason(offer, { ...expect, networkId: networkId('Public Global Stellar Network ; September 2015') }),
  };
}

export async function runLocalHdPipeline(opts: LocalRunOptions): Promise<{ report: LocalRunReport; files: LocalRunFiles }> {
  const { photo, outDir, pool, vkey } = opts;
  const log = opts.onLog ?? ((line: string) => console.log(line));
  mkdirSync(outDir, { recursive: true });

  const z = opts.z ?? (await createZkcp());
  const terms = loadScenario();
  const binding = offerBinding(terms);
  const network = networkId(PASSPHRASE);
  const agency = opts.agency ?? z.newKeyPair();
  const total = photo.tileCount;
  const step = total <= 10 ? 1 : total <= 50 ? 5 : 25;

  const loadStart = os.loadavg();
  let t0 = performance.now();
  const provers = await startPool(pool);
  let proven = 0;
  let offerResult: Awaited<ReturnType<typeof createHdOffer>>;
  try {
    offerResult = await createHdOffer(z, photo.rgb, photo.geometry, agency.pk, network, binding, {
      prove: provers.prove,
      concurrency: poolConcurrency(pool),
      ...(opts.secrets ? { secrets: opts.secrets } : {}),
      onTile: () => {
        proven++;
        if (proven % step === 0 || proven === total) log(`${proven}/${total} tuiles prouvées`);
      },
    });
  } finally {
    provers.close();
  }
  const { offer, preview, keySecret } = offerResult;
  const sorted = [...provers.stats.tileMs].sort((a, b) => a - b);
  const proveStats = {
    wallSeconds: secs(t0),
    tileSeconds: {
      min: +(sorted[0]! / 1000).toFixed(2),
      median: +(sorted[sorted.length >> 1]! / 1000).toFixed(2),
      max: +(sorted.at(-1)! / 1000).toFixed(2),
    },
    proverPeakRssMiB: provers.stats.poolPeakRssMiB,
    parentPeakRssMiB: mib(),
    loadAverageAtEnd: os.loadavg(),
  };

  const pw = photo.width >> photo.geometry.logBlock;
  const ph = photo.height >> photo.geometry.logBlock;
  const offerPath = join(outDir, 'offer.json');
  const previewPath = join(outDir, `preview-${pw}x${ph}.png`);
  const decryptedPath = join(outDir, `decrypted-${photo.width}x${photo.height}.png`);
  const reportPath = join(outDir, 'report.json');
  writeFileSync(offerPath, JSON.stringify(offer));
  writeFileSync(previewPath, encodePng(pw, ph, preview));

  const expect: HdExpect = { buyerPk: agency.pk, networkId: network, offerBinding: binding, geometry: photo.geometry, preview };
  t0 = performance.now();
  const check = await verifyHdOffer(z, vkey, offer, expect);
  const verifySeconds = secs(t0);
  if (!check.ok) throw new Error(`offre refusée par la vérification locale : ${check.reason}`);
  const refusals = await buildAdaptiveRefusals(z, vkey, offer, expect, terms);

  t0 = performance.now();
  const recovered = openHdOffer(z, offer, keySecret, agency.sk);
  const decryptSeconds = secs(t0);
  let otherAgencyKeyRefused = false;
  try {
    openHdOffer(z, offer, keySecret, z.newKeyPair().sk);
  } catch {
    otherAgencyKeyRefused = true;
  }
  writeFileSync(decryptedPath, encodePng(photo.width, photo.height, recovered));

  const { wasm: _w, zkey: _z, ...proverPublic } = pool;
  const report: LocalRunReport = {
    date: new Date().toISOString(),
    simulation: {
      localOnly: true,
      networkRequests: 0,
      stellarTransaction: false,
      simulatedSteps: ['agency-keypair', 'scenario-terms', 'claim-key-reveal-without-escrow'],
      note: 'Essai local uniquement : aucune transaction Stellar, aucun appel réseau. Clé agence, termes et révélation de clé sont simulés en mémoire.',
    },
    photo: {
      pngSha256: photo.pngSha256,
      rgbSha256: photo.rgbSha256,
      width: photo.width,
      height: photo.height,
      tileCount: total,
      ...(opts.preparedCopy ? { preparedCopy: opts.preparedCopy } : {}),
    },
    geometry: photo.geometry,
    prover: proverPublic,
    machine: {
      cpus: os.cpus().length,
      cpuModel: os.cpus()[0]?.model,
      memGiB: Math.round(os.totalmem() / 2 ** 30),
      loadAverageAtStart: loadStart,
    },
    prove: proveStats,
    offer: {
      bytes: statSync(offerPath).size,
      manifestRoot: offer.manifestRoot,
      keyLock: offer.keyLock,
      previewSha256: sha(preview),
    },
    verifySeconds,
    refusals,
    decryptSeconds,
    recovered: {
      bytes: recovered.length,
      rgbSha256: sha(recovered),
      identicalRgb: Buffer.from(recovered).equals(Buffer.from(photo.rgb)),
      otherAgencyKeyRefused,
    },
    parentPeakRssMiB: mib(),
  };
  writeFileSync(reportPath, JSON.stringify(report, null, 1) + '\n');
  return { report, files: { offerPath, previewPath, decryptedPath, reportPath } };
}
