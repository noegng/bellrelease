// HD local run on a real photo, with fresh secrets and measured time and memory:
//   agency keygen (simulated) → seller seals tiles under one release secret → proves every tile
//   → agency verifies the whole offer locally (+ adaptive refusals)
//   → keySecret revealed in memory (simulated, no Stellar tx, no network) → agency decrypts and compares RGB.
// Usage:
//   pnpm hd:try /path/to/photo.png                    isolated user trial under out/user-runs/...
//   pnpm hd:try /path/to/photo.jpg --fit quick        isolated 256×144 copy (4 tiles), original untouched
//   pnpm hd:try /path/to/photo.png --check            validate format, dimensions, prerequisites & time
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
    'BellRelease HD local trial (offline, local simulation only)',
    '',
    'Commands:',
    '  pnpm hd:try /path/to/photo.png                Isolated trial on an 8-bit RGB PNG (multiple of 128×72)',
    '  pnpm hd:try /path/to/photo.png --check        Check photo, prerequisites and time estimate without proving',
    '  pnpm hd:try /path/to/photo.jpg --fit quick    Isolated 256×144 copy (4 tiles, ≈ 10–15 s), original untouched',
    '  pnpm hd:try /path/to/photo.jpg --fit 1920x1080  Isolated 1920×1080 copy (225 tiles, ≈ 10–13 min)',
    '  pnpm hd:run                                       Reference Aldrin run at 1920×1080 (out/hd/ + results/)',
    '',
    'Options:',
    '  --photo <path>     Photo path (same as the positional argument or HD_PHOTO)',
    '  --fit <target>     Prepare an isolated 8-bit RGB PNG copy: quick (256×144), 720p, 1080p or <W>x<H>',
    '  --out <folder>     Output folder (must be under out/ or outside the git repository)',
    '  --check            Preflight check without generating proofs',
    '  -h, --help         Show this help',
    '',
    'Prerequisites (once per fresh clone):',
    '  pnpm hd:build',
    `  curl -LO ${PTAU_URL}`,
    '  PTAU=./powersOfTau28_hez_final_19.ptau pnpm hd:try:setup',
    '  cargo fetch --locked --manifest-path prover/Cargo.toml   (or HD_PROVER=legacy without Rust)',
    '',
    'What stays local:',
    '  - The original is never modified; output is isolated in out/user-runs/... (ignored by git).',
    '  - No network request and no Stellar transaction; agency, terms and key release are simulated in memory.',
    '  - No secret key or release secret is printed or written to disk.',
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
        `HD circuit missing (${displayPath(opts.wasm)}, not tracked in git) → run once: pnpm hd:build (≈ 30–50 s)`,
      );
    } else {
      missing.push(
        `HD circuit missing (${displayPath(opts.wasm)}) and circom not found in PATH → install Circom 2.2.3, then run: pnpm hd:build`,
      );
    }
  }

  if (!existsSync(opts.zkey)) {
    missing.push(
      `HD proving key missing (${displayPath(opts.zkey)}, not tracked in git) → download pot19 (604 MB), then run once (≈ 4–5 min): ` +
        `curl -LO ${PTAU_URL} && PTAU=./powersOfTau28_hez_final_19.ptau pnpm hd:try:setup`,
    );
  }

  if (opts.mode === 'native' && !existsSync(nativePath)) {
    if (!existsSync(join(PROTO_ROOT, 'prover', 'Cargo.toml')) || !hasCargo()) {
      missing.push(
        'Native prover not compiled and Rust/Cargo unavailable → install Rust (https://rustup.rs), or run without it using HD_PROVER=legacy (slower, ≈ 5.2 GB RAM per process)',
      );
    } else if (!hasCargoCache()) {
      missing.push(
        'Native prover not compiled and offline Cargo cache incomplete → run once: cargo fetch --locked --manifest-path prover/Cargo.toml (or use HD_PROVER=legacy)',
      );
    }
  }

  if (opts.fitNeedsConverter && !hasSips() && !hasFfmpeg()) {
    const { width, height, photoPath } = opts.fitNeedsConverter;
    missing.push(
      `Neither sips (macOS) nor ffmpeg found to convert or crop with --fit → convert to an 8-bit RGB PNG, ${width}×${height} ` +
        `(e.g. ffmpeg -i "${photoPath}" -vf "scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}" -pix_fmt rgb24 photo-rgb.png) then run again without --fit`,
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
      `Neither sips (macOS) nor ffmpeg found for --fit: convert manually to an 8-bit RGB PNG, ${target.width}×${target.height}, ` +
        `e.g. ffmpeg -i "${absPath}" -vf "scale=${target.width}:${target.height}:force_original_aspect_ratio=increase,crop=${target.width}:${target.height}" -pix_fmt rgb24 photo-rgb.png`,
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
    note: 'Original file untouched; isolated copy converted with ffmpeg. The proofs and decryption cover the RGB bytes of this copy.',
  };
}

export async function loadLocalTrialVkey(zkeyPath: string): Promise<unknown> {
  return zKey.exportVerificationKey(zkeyPath);
}

function assertFileExistsForCheck(photoPath: string): { absPath: string; format: ImageFormat; bytes: Buffer } {
  const absPath = resolve(photoPath);
  if (!existsSync(absPath)) throw new Error(`Photo file not found: ${photoPath}`);
  const st = statSync(absPath);
  if (!st.isFile()) throw new Error(`The path is not a regular file: ${photoPath}`);
  if (st.size === 0) throw new Error(`Photo file is empty (0 bytes): ${photoPath}`);
  const bytes = readFileSync(absPath);
  const format = detectImageFormat(bytes);
  if (format === 'unknown') {
    throw new Error(`Unrecognized image format for ${photoPath}: provide a valid PNG, JPEG, HEIC or WebP.`);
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
        modeLabel = `isolated copy via --fit (${src.format.toUpperCase()} → 8-bit RGB PNG ${dims.width}×${dims.height}, original untouched)`;
        if (needsExternalFitConverter(src.bytes, src.format, dims)) {
          fitNeedsConverter = { width: dims.width, height: dims.height, photoPath: src.absPath };
        }
      } else {
        const v = validatePhotoFile(photoArg);
        dims = { width: v.width, height: v.height };
        modeLabel = `8-bit RGB PNG ${dims.width}×${dims.height} read directly (original untouched)`;
      }
      const missing = checkUserTrialPrerequisites({
        wasm,
        zkey,
        mode: pool.mode,
        ...(fitNeedsConverter ? { fitNeedsConverter } : {}),
      });
      const tiles = tileCount({ ...HD_1080P, width: dims.width, height: dims.height });
      const est = estimateRunTime(tiles, pool.mode, pool.processes);
      console.log('[LOCAL SIMULATION · PREFLIGHT CHECK] Nothing sent over the network, no Stellar transaction.');
      console.log(`Photo:       ${modeLabel}`);
      console.log(`Tiles:       ${tiles} of 128×72 → preview ${dims.width >> 3}×${dims.height >> 3}`);
      console.log(`Estimate:    ${est.label} (${pool.mode}) · ${est.ramNote}`);
      console.log(`Output:      ${displayPath(outDir)} (isolated, not tracked by git)`);
      if (missing.length > 0) {
        console.error('Missing prerequisites:');
        for (const item of missing) console.error(`  - ${item}`);
        process.exitCode = 1;
        return;
      }
      console.log('Ready:       all prerequisites found, run again without --check');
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
      throw new Error(`Missing prerequisites:\n  - ${missing.join('\n  - ')}`);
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
    console.log('[LOCAL SIMULATION] Nothing sent over the network, no Stellar transaction.');
    console.log('Simulated:   agency key, sale terms (fixture) and key release, all in memory.');
    console.log(
      `Photo:       ${validated.width}×${validated.height} (${validated.tileCount} tile(s) of 128×72, preview ${validated.width >> 3}×${validated.height >> 3})` +
        (preparedCopy ? ', isolated copy prepared, original untouched' : ', original untouched'),
    );
    console.log(`Estimate:    ${est.label} (${pool.mode}) · ${est.ramNote}`);
    console.log(`Output:      ${displayPath(outDir)} (isolated, ignored by git)`);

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

    const refusals = Object.values(report.refusals);
    const refused = refusals.filter((reason) => reason !== 'ok').length;
    console.log('');
    console.log('=== Local trial summary (simulation, no network) ===');
    console.log(`Proofs:      ${validated.tileCount} tile(s) in ${report.prove.wallSeconds} s (prover peak ${report.prove.proverPeakRssMiB} MiB)`);
    console.log(`Verified:    ${report.verifySeconds} s, ${refused}/${refusals.length} tampered offers refused`);
    console.log(`Decrypted:   ${report.decryptSeconds} s, identical RGB = ${report.recovered.identicalRgb}, other key refused = ${report.recovered.otherAgencyKeyRefused}`);
    console.log(`Files:       ${displayPath(files.previewPath)}, ${displayPath(files.decryptedPath)}, ${displayPath(files.offerPath)}, ${displayPath(files.reportPath)}`);
    console.log('Safety:      original untouched, output outside git, no secret printed.');
    return;
  }

  // Reference 1920×1080 Aldrin run (`pnpm hd:run` without user photo).
  const missing = checkHdPrerequisites({ wasm, zkey, vkey: vkeyPath, mode: pool.mode });
  const defaultPhoto = join(OUT_DIR, 'hd', 'aldrin-1920x1080.png');
  if (!existsSync(defaultPhoto)) {
    throw new Error('Reference photo missing: run `pnpm hd:photo`, or try your own with `pnpm hd:try /path/to/photo.png`.');
  }
  if (missing.length > 0) {
    throw new Error(`Missing prerequisites:\n  - ${missing.join('\n  - ')}`);
  }
  const validated = validatePhotoFile(defaultPhoto);
  if (validated.width !== HD_1080P.width || validated.height !== HD_1080P.height) {
    throw new Error(`Reference photo must be 1920×1080, got ${validated.width}×${validated.height}`);
  }
  console.log('[LOCAL SIMULATION · 1920×1080 REFERENCE] Nothing sent over the network, no Stellar transaction.');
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
    console.error(`Error: ${(err as Error).message}`);
    process.exit(1);
  }
}
