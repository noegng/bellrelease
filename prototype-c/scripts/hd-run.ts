// HD local run on a real photo, with fresh secrets and measured time and memory:
//   agency keygen (simulated) → seller seals tiles under one release secret → proves every tile
//   → agency verifies the whole offer locally (+ adaptive refusals)
//   → keySecret revealed in memory (simulated, no Stellar tx, no network) → agency decrypts and compares RGB.
// Usage:
//   pnpm hd:try /chemin/photo.png                    isolated user trial under out/user-runs/...
//   pnpm hd:try /chemin/photo.jpg --fit quick        isolated 256×144 copy (4 tiles), original untouched
//   pnpm hd:try /chemin/photo.png --check            validate format, dimensions, prerequisites & time
//   pnpm hd:run                                      reference 1920×1080 Aldrin run → out/hd/ & results/
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zKey } from 'snarkjs';
import {
  checkHdPrerequisites,
  estimateRunTime,
  parseHdRunArgs,
  runLocalHdPipeline,
} from '../src/hd/local-run.ts';
import { NATIVE_PROVER } from '../src/hd/native.ts';
import {
  detectImageFormat,
  inspectPngHeader,
  parseFitTarget,
  prepareFittedPhoto,
  resolveIsolatedOutDir,
  validatePhotoFile,
  type ImageFormat,
  type PreparedPhoto,
  type ValidatedPhoto,
} from '../src/hd/photo.ts';
import { poolFromEnv, type PoolOptions } from '../src/hd/pool.ts';
import { HD_1080P, tileCount } from '../src/hd/tiles.ts';
import { BUILD_DIR, FIXTURES_DIR, OUT_DIR, PROTO_ROOT } from '../src/paths.ts';

const PTAU_URL = 'https://circom.info/powersOfTau28_hez_final_19.ptau';
const PURE_NODE_PNG_COLOR_TYPES = new Set([0, 2, 4, 6]);

function usage(): string {
  return [
    'Essai local BellRelease HD (hors ligne, simulation locale uniquement)',
    '',
    'Commandes :',
    '  pnpm hd:try /chemin/vers/photo.png                Essai isolé sur un PNG RGB 8 bits (multiple de 128×72)',
    '  pnpm hd:try /chemin/vers/photo.png --check        Vérifie photo, prérequis et temps estimé sans prouver',
    '  pnpm hd:try /chemin/vers/photo.jpg --fit quick    Copie isolée 256×144 (4 tuiles, ≈ 10–15 s), original intact',
    '  pnpm hd:try /chemin/vers/photo.jpg --fit 1920x1080  Copie isolée 1920×1080 (225 tuiles, ≈ 10–13 min)',
    '  pnpm hd:run                                       Run de référence Aldrin 1920×1080 (out/hd/ + results/)',
    '',
    'Options :',
    '  --photo <chemin>   Chemin de la photo (équivalent à l’argument positionnel ou HD_PHOTO)',
    '  --fit <cible>      Prépare une copie isolée en PNG RGB 8 bits : quick (256×144), 720p, 1080p ou <W>x<H>',
    '  --out <dossier>    Dossier de sortie (doit être sous out/ ou hors du dépôt git)',
    '  --check            Contrôle préalable sans génération de preuves',
    '  -h, --help         Affiche cette aide',
    '',
    'Prérequis (une seule fois sur un clone neuf) :',
    '  pnpm hd:build',
    `  curl -LO ${PTAU_URL}`,
    '  PTAU=./powersOfTau28_hez_final_19.ptau pnpm hd:try:setup',
    '  cargo fetch --locked --manifest-path prover/Cargo.toml   (ou HD_PROVER=legacy sans Rust)',
    '',
    'Garanties locales :',
    '  - Original jamais modifié ; sortie isolée dans out/user-runs/... (ignoré par git).',
    '  - Zéro requête réseau, zéro transaction Stellar ; agence, termes et révélation simulés en mémoire.',
    '  - Aucune clé secrète ni secret de libération affiché ou écrit sur disque.',
  ].join('\n');
}

function commandWorks(cmd: string, args: string[]): boolean {
  try {
    execFileSync(cmd, args, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function hasOfflineCargoCache(): boolean {
  try {
    const rustcInfo = execFileSync('rustc', ['-vV'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const host = /^host:\s*(\S+)/m.exec(rustcInfo)?.[1];
    if (!host) return false;
    execFileSync(
      'cargo',
      [
        'metadata',
        '--format-version',
        '1',
        '--offline',
        '--locked',
        '--filter-platform',
        host,
        '--manifest-path',
        join(PROTO_ROOT, 'prover', 'Cargo.toml'),
      ],
      { stdio: 'ignore' },
    );
    return true;
  } catch {
    return false;
  }
}

export interface UserTrialPrereqOptions {
  wasm: string;
  zkey: string;
  mode: PoolOptions['mode'];
  nativeProverPath?: string;
  fitNeedsConverter?: { width: number; height: number; photoPath: string };
  probes?: {
    hasCircom?: () => boolean;
    hasCargo?: () => boolean;
    hasOfflineCargoCache?: () => boolean;
    hasSips?: () => boolean;
    hasFfmpeg?: () => boolean;
  };
}

export function checkUserTrialPrerequisites(opts: UserTrialPrereqOptions): string[] {
  const missing: string[] = [];
  const hasCircom = opts.probes?.hasCircom ?? (() => commandWorks('circom', ['--version']));
  const hasCargo = opts.probes?.hasCargo ?? (() => commandWorks('cargo', ['--version']) && commandWorks('rustc', ['--version']));
  const hasCargoCache = opts.probes?.hasOfflineCargoCache ?? hasOfflineCargoCache;
  const hasSips = opts.probes?.hasSips ?? (() => commandWorks('sips', ['--version']));
  const hasFfmpeg = opts.probes?.hasFfmpeg ?? (() => commandWorks('ffmpeg', ['-version']));
  const nativePath = opts.nativeProverPath ?? NATIVE_PROVER;

  if (!existsSync(opts.wasm)) {
    if (hasCircom()) {
      missing.push(
        `Circuit HD absent (${displayPath(opts.wasm)}, non versionné dans git) → lancer une fois : pnpm hd:build (≈ 30–50 s)`,
      );
    } else {
      missing.push(
        `Circuit HD absent (${displayPath(opts.wasm)}) et « circom » introuvable dans le PATH → installer Circom 2.2.3 puis lancer : pnpm hd:build`,
      );
    }
  }

  if (!existsSync(opts.zkey)) {
    missing.push(
      `Clé de preuve HD absente (${displayPath(opts.zkey)}, non versionnée dans git) → télécharger pot19 (604 Mo) puis lancer une fois (≈ 4–5 min) : ` +
        `curl -LO ${PTAU_URL} && PTAU=./powersOfTau28_hez_final_19.ptau pnpm hd:try:setup`,
    );
  }

  if (opts.mode === 'native' && !existsSync(nativePath)) {
    if (!existsSync(join(PROTO_ROOT, 'prover', 'Cargo.toml')) || !hasCargo()) {
      missing.push(
        'Prouveur natif non compilé et Rust/Cargo indisponible → installer Rust (https://rustup.rs) ou lancer sans Rust avec HD_PROVER=legacy (plus lent, ≈ 5,2 Go RAM par processus)',
      );
    } else if (!hasCargoCache()) {
      missing.push(
        'Prouveur natif non compilé et cache Cargo hors ligne incomplet → lancer une fois : cargo fetch --locked --manifest-path prover/Cargo.toml (ou utiliser HD_PROVER=legacy)',
      );
    }
  }

  if (opts.fitNeedsConverter && !hasSips() && !hasFfmpeg()) {
    const { width, height, photoPath } = opts.fitNeedsConverter;
    missing.push(
      `Outil « sips » (macOS) ou « ffmpeg » absent pour convertir/recadrer avec --fit → convertir en PNG RGB 8 bits ${width}×${height} ` +
        `(ex. ffmpeg -i "${photoPath}" -vf "scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}" -pix_fmt rgb24 photo-rgb.png) puis relancer sans --fit`,
    );
  }

  return missing;
}

export function needsExternalFitConverter(
  bytes: Uint8Array,
  format: ImageFormat,
  target: { width: number; height: number },
): boolean {
  if (format !== 'png') return true;
  try {
    const h = inspectPngHeader(bytes);
    return !(
      h.width === target.width &&
      h.height === target.height &&
      h.bitDepth === 8 &&
      h.interlace === 0 &&
      PURE_NODE_PNG_COLOR_TYPES.has(h.colorType)
    );
  } catch {
    return true;
  }
}

export function prepareFittedPhotoWithFallback(
  photoPath: string,
  target: { width: number; height: number },
  outDir: string,
  probes?: { hasSips?: () => boolean; hasFfmpeg?: () => boolean },
): PreparedPhoto {
  const absPath = resolve(photoPath);
  const bytes = readFileSync(absPath);
  const format = detectImageFormat(bytes);
  const needsExt = needsExternalFitConverter(bytes, format, target);
  const hasSips = probes?.hasSips ?? (() => commandWorks('sips', ['--version']));
  const hasFfmpeg = probes?.hasFfmpeg ?? (() => commandWorks('ffmpeg', ['-version']));

  if (!needsExt || hasSips()) {
    return prepareFittedPhoto(photoPath, target, outDir);
  }
  if (!hasFfmpeg()) {
    throw new Error(
      `Outils « sips » (macOS) et « ffmpeg » absents pour --fit : convertir manuellement en PNG RGB 8 bits ${target.width}×${target.height}, ` +
        `par ex. ffmpeg -i "${absPath}" -vf "scale=${target.width}:${target.height}:force_original_aspect_ratio=increase,crop=${target.width}:${target.height}" -pix_fmt rgb24 photo-rgb.png`,
    );
  }

  mkdirSync(outDir, { recursive: true });
  const dstPath = join(outDir, `prepared-${target.width}x${target.height}.png`);
  const vf = `scale=${target.width}:${target.height}:force_original_aspect_ratio=increase,crop=${target.width}:${target.height}`;
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', absPath, '-vf', vf, '-frames:v', '1', '-pix_fmt', 'rgb24', dstPath], {
    stdio: 'pipe',
  });
  const validated = validatePhotoFile(dstPath);
  return {
    validated,
    preparedCopyPath: dstPath,
    sourcePath: absPath,
    sourceFormat: format,
    sourceSha256: createHash('sha256').update(bytes).digest('hex'),
    note: 'Fichier original intact ; copie isolée convertie via ffmpeg. La preuve et le déchiffrement portent sur les octets RGB de cette copie.',
  };
}

export async function loadLocalTrialVkey(zkeyPath: string): Promise<unknown> {
  return zKey.exportVerificationKey(zkeyPath);
}

function assertFileExistsForCheck(photoPath: string): { absPath: string; format: ImageFormat; bytes: Buffer } {
  const absPath = resolve(photoPath);
  if (!existsSync(absPath)) throw new Error(`Fichier photo introuvable : ${photoPath}`);
  const st = statSync(absPath);
  if (!st.isFile()) throw new Error(`Le chemin indiqué n’est pas un fichier régulier : ${photoPath}`);
  if (st.size === 0) throw new Error(`Fichier photo vide (0 octet) : ${photoPath}`);
  const bytes = readFileSync(absPath);
  const format = detectImageFormat(bytes);
  if (format === 'unknown') {
    throw new Error(`Format d’image non reconnu pour ${photoPath} : fournir un PNG, JPEG, HEIC ou WebP valide.`);
  }
  return { absPath, format, bytes };
}

function displayPath(p: string): string {
  const rel = relative(PROTO_ROOT, p);
  return rel && !rel.startsWith('..') ? rel : p;
}

async function main(): Promise<void> {
  const args = parseHdRunArgs(process.argv.slice(2), process.env);
  if (args.help) {
    console.log(usage());
    return;
  }

  const circuitDir = join(BUILD_DIR, 'zkcp_tile_128x72');
  const wasm = join(circuitDir, 'zkcp_tile_128x72_js', 'zkcp_tile_128x72.wasm');
  const zkey = join(circuitDir, 'zkcp_tile_128x72_final.zkey');
  const vkeyPath = join(FIXTURES_DIR, 'hd-vkey.json');
  const pool = poolFromEnv(wasm, zkey);

  if (args.userMode) {
    const photoArg = args.photoPath!;
    const outDir = resolveIsolatedOutDir(photoArg, args.outDir);

    if (args.checkOnly) {
      let dims: { width: number; height: number };
      let modeLabel: string;
      let fitNeedsConverter: { width: number; height: number; photoPath: string } | undefined;
      if (args.fit) {
        dims = parseFitTarget(args.fit);
        const src = assertFileExistsForCheck(photoArg);
        modeLabel = `copie isolée via --fit (${src.format.toUpperCase()} → PNG RGB 8 bits ${dims.width}×${dims.height}, original intact)`;
        if (needsExternalFitConverter(src.bytes, src.format, dims)) {
          fitNeedsConverter = { width: dims.width, height: dims.height, photoPath: src.absPath };
        }
      } else {
        const v = validatePhotoFile(photoArg);
        dims = { width: v.width, height: v.height };
        modeLabel = `lecture directe PNG RGB 8 bits ${dims.width}×${dims.height} (original intact)`;
      }
      const missing = checkUserTrialPrerequisites({
        wasm,
        zkey,
        mode: pool.mode,
        ...(fitNeedsConverter ? { fitNeedsConverter } : {}),
      });
      const tiles = tileCount({ ...HD_1080P, width: dims.width, height: dims.height });
      const est = estimateRunTime(tiles, pool.mode, pool.processes);
      console.log('[SIMULATION LOCALE · CONTRÔLE PRÉALABLE] Aucun envoi réseau, aucune transaction Stellar.');
      console.log(`Photo      : ${modeLabel}`);
      console.log(`Tuiles     : ${tiles} tuile(s) 128×72 → aperçu ${dims.width >> 3}×${dims.height >> 3}`);
      console.log(`Estimation : ${est.label} (${pool.mode}) · ${est.ramNote}`);
      console.log(`Sortie     : ${displayPath(outDir)} (isolée, hors suivi git)`);
      if (missing.length > 0) {
        console.error('Prérequis manquants :');
        for (const item of missing) console.error(`  - ${item}`);
        process.exitCode = 1;
        return;
      }
      console.log('Prérequis  : OK (prêt à lancer sans --check)');
      return;
    }

    let fitNeedsConverter: { width: number; height: number; photoPath: string } | undefined;
    if (args.fit) {
      const dims = parseFitTarget(args.fit);
      const src = assertFileExistsForCheck(photoArg);
      if (needsExternalFitConverter(src.bytes, src.format, dims)) {
        fitNeedsConverter = { width: dims.width, height: dims.height, photoPath: src.absPath };
      }
    }
    const missing = checkUserTrialPrerequisites({
      wasm,
      zkey,
      mode: pool.mode,
      ...(fitNeedsConverter ? { fitNeedsConverter } : {}),
    });
    if (missing.length > 0) {
      throw new Error(`Prérequis manquants :\n  - ${missing.join('\n  - ')}`);
    }

    let validated: ValidatedPhoto;
    let preparedCopy: { path: string; sourceFormat: string; sourceSha256: string; note: string } | undefined;
    if (args.fit) {
      const prepared = prepareFittedPhotoWithFallback(photoArg, parseFitTarget(args.fit), outDir);
      validated = prepared.validated;
      preparedCopy = {
        path: displayPath(prepared.preparedCopyPath),
        sourceFormat: prepared.sourceFormat,
        sourceSha256: prepared.sourceSha256,
        note: prepared.note,
      };
    } else {
      validated = validatePhotoFile(photoArg);
    }

    const est = estimateRunTime(validated.tileCount, pool.mode, pool.processes);
    console.log('[SIMULATION LOCALE] Aucun envoi réseau, aucune transaction Stellar.');
    console.log('Simulé     : clé agence, termes de vente (fixture) et révélation de clé en mémoire.');
    console.log(
      `Photo      : ${validated.width}×${validated.height} (${validated.tileCount} tuile(s) 128×72, aperçu ${validated.width >> 3}×${validated.height >> 3})` +
        (preparedCopy ? ' · copie isolée préparée, original intact' : ' · original intact'),
    );
    console.log(`Estimation : ${est.label} (${pool.mode}) · ${est.ramNote}`);
    console.log(`Sortie     : ${displayPath(outDir)} (isolée, ignorée par git)`);

    // Derive the verification key directly from the local zkey so local trials work after
    // `pnpm hd:try:setup` without overwriting git-tracked `fixtures/hd-vkey.json`.
    const vkey = await loadLocalTrialVkey(zkey);
    const { report, files } = await runLocalHdPipeline({
      photo: validated,
      outDir,
      pool,
      vkey,
      ...(preparedCopy ? { preparedCopy } : {}),
    });

    const refusalCount = Object.keys(report.refusals).length;
    console.log('');
    console.log('=== Résumé de l’essai local (simulation sans réseau) ===');
    console.log(`Preuves    : ${validated.tileCount} tuile(s) en ${report.prove.wallSeconds} s (pic prouveur ${report.prove.proverPeakRssMiB} Mio)`);
    console.log(`Vérif.     : ${report.verifySeconds} s · ${refusalCount}/${refusalCount} refus simulés conformes`);
    console.log(`Déchiffr.  : ${report.decryptSeconds} s · RGB identique = ${report.recovered.identicalRgb} · autre clé refusée = ${report.recovered.otherAgencyKeyRefused}`);
    console.log(`Fichiers   : ${displayPath(files.previewPath)}, ${displayPath(files.decryptedPath)}, ${displayPath(files.offerPath)}, ${displayPath(files.reportPath)}`);
    console.log('Sécurité   : original intact, sortie isolée hors git, aucun secret affiché.');
    return;
  }

  // Reference 1920×1080 Aldrin run (`pnpm hd:run` without user photo).
  const missing = checkHdPrerequisites({ wasm, zkey, vkey: vkeyPath, mode: pool.mode });
  const defaultPhoto = join(OUT_DIR, 'hd', 'aldrin-1920x1080.png');
  if (!existsSync(defaultPhoto)) {
    throw new Error('Photo de référence absente : lancer `pnpm hd:photo`, ou essayer votre photo avec `pnpm hd:try /chemin/photo.png`.');
  }
  if (missing.length > 0) {
    throw new Error(`Prérequis manquants :\n  - ${missing.join('\n  - ')}`);
  }
  const validated = validatePhotoFile(defaultPhoto);
  if (validated.width !== HD_1080P.width || validated.height !== HD_1080P.height) {
    throw new Error(`Photo de référence attendue en 1920×1080, reçu ${validated.width}×${validated.height}`);
  }
  console.log('[SIMULATION LOCALE · RÉFÉRENCE 1920×1080] Aucun envoi réseau, aucune transaction Stellar.');
  const vkey = JSON.parse(readFileSync(vkeyPath, 'utf8'));
  const { report } = await runLocalHdPipeline({
    photo: validated,
    outDir: join(OUT_DIR, 'hd'),
    pool,
    vkey,
  });
  const resultFile = process.env.HD_RESULT ?? `hd-measures-${pool.mode}.json`;
  writeFileSync(join(PROTO_ROOT, 'results', resultFile), JSON.stringify(report, null, 1) + '\n');
  console.log(JSON.stringify(report, null, 1));
}

function isDirectEntry(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
  }
}

if (isDirectEntry()) {
  try {
    await main();
    process.exit(process.exitCode ?? 0);
  } catch (err) {
    console.error(`Erreur : ${(err as Error).message}`);
    process.exit(1);
  }
}
