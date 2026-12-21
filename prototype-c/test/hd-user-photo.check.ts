import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { encodePng } from '../../scripts/lib/png.ts';
import {
  checkUserTrialPrerequisites,
  loadLocalTrialVkey,
  needsExternalFitConverter,
  prepareFittedPhotoWithFallback,
} from '../scripts/hd-run.ts';
import {
  checkHdPrerequisites,
  estimateRunTime,
  parseHdRunArgs,
  runLocalHdPipeline,
} from '../src/hd/local-run.ts';
import {
  detectImageFormat,
  parseFitTarget,
  prepareFittedPhoto,
  resolveIsolatedOutDir,
  validatePhotoFile,
} from '../src/hd/photo.ts';
import { newHdSecrets } from '../src/hd/sale.ts';
import { FIXTURES_DIR, OUT_DIR, PROTO_ROOT, REPO_ROOT } from '../src/paths.ts';
import { createZkcp, type Zkcp } from '../src/zkcp.ts';
import { SMALL, smallTileSetup } from './hd-setup.ts';

let tmpDir: string;
let z: Zkcp;
let setup: Awaited<ReturnType<typeof smallTileSetup>>;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), Buffer.from(data)]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function makeCustomPng(
  width: number,
  height: number,
  bitDepth: number,
  colorType: number,
  interlace: number,
  pixels?: Uint8Array,
): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = bitDepth;
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = interlace;
  const bppByColor: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };
  const bpp = bppByColor[colorType] ?? 1;
  const stride = width * bpp * (bitDepth / 8);
  const raw = Buffer.alloc((stride + 1) * height);
  if (pixels) {
    for (let y = 0; y < height; y++) {
      raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

before(async () => {
  tmpDir = mkdtempSync(join(os.tmpdir(), 'bellrelease-hd-user-'));
  z = await createZkcp();
  setup = await smallTileSetup();
});

after(async () => {
  rmSync(tmpDir, { recursive: true, force: true });
  await (globalThis as { curve_bn128?: { terminate(): Promise<void> } }).curve_bn128?.terminate();
});

test('validation photo : accepte PNG RGB 8 bits multiple de 128×72', () => {
  const rgb = new Uint8Array(randomBytes(256 * 144 * 3));
  const file = join(tmpDir, 'ok-256x144.png');
  writeFileSync(file, encodePng(256, 144, rgb));
  const v = validatePhotoFile(file);
  assert.equal(v.width, 256);
  assert.equal(v.height, 144);
  assert.equal(v.tileCount, 4);
  assert.deepEqual(v.geometry, { width: 256, height: 144, tileW: 128, tileH: 72, logBlock: 3 });
  assert.equal(v.rgbSha256, sha256(rgb));
});

test('validation photo : rejette fichier absent, dossier et fichier vide', () => {
  assert.throws(() => validatePhotoFile(join(tmpDir, 'nope.png')), /introuvable/i);
  assert.throws(() => validatePhotoFile(tmpDir), /dossier|fichier régulier/i);
  const empty = join(tmpDir, 'empty.png');
  writeFileSync(empty, Buffer.alloc(0));
  assert.throws(() => validatePhotoFile(empty), /vide/i);
});

test('validation photo : rejette JPEG, texte et PNG non RGB 8 bits non entrelacé', () => {
  const jpg = join(tmpDir, 'sample.jpg');
  writeFileSync(jpg, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]));
  assert.equal(detectImageFormat(readFileSync(jpg)), 'jpeg');
  assert.throws(() => validatePhotoFile(jpg), /JPEG.*--fit/is);

  const txt = join(tmpDir, 'notes.txt');
  writeFileSync(txt, 'ceci nest pas une image');
  assert.equal(detectImageFormat(readFileSync(txt)), 'unknown');
  assert.throws(() => validatePhotoFile(txt), /PNG/i);

  const rgba = join(tmpDir, 'rgba.png');
  writeFileSync(rgba, makeCustomPng(128, 72, 8, 6, 0));
  assert.throws(() => validatePhotoFile(rgba), /RGBA|alpha/i);

  const gray = join(tmpDir, 'gray.png');
  writeFileSync(gray, makeCustomPng(128, 72, 8, 0, 0));
  assert.throws(() => validatePhotoFile(gray), /gris/i);

  const depth16 = join(tmpDir, 'rgb16.png');
  writeFileSync(depth16, makeCustomPng(128, 72, 16, 2, 0));
  assert.throws(() => validatePhotoFile(depth16), /16 bits/i);

  const interlaced = join(tmpDir, 'interlaced.png');
  writeFileSync(interlaced, makeCustomPng(128, 72, 8, 2, 1));
  assert.throws(() => validatePhotoFile(interlaced), /entrelacé/i);

  const corrupt = join(tmpDir, 'corrupt.png');
  const valid = Buffer.from(encodePng(128, 72, new Uint8Array(128 * 72 * 3)));
  writeFileSync(corrupt, valid.subarray(0, 60));
  assert.throws(() => validatePhotoFile(corrupt), /corrompu|invalide|unexpected|end of file/i);
});

test('validation photo : rejette dimensions non multiples de 128×72 ou excessives', () => {
  const badW = join(tmpDir, 'bad-w.png');
  writeFileSync(badW, encodePng(100, 72, new Uint8Array(100 * 72 * 3)));
  assert.throws(() => validatePhotoFile(badW), /100×72.*128×72/s);

  const badH = join(tmpDir, 'bad-h.png');
  writeFileSync(badH, encodePng(128, 100, new Uint8Array(128 * 100 * 3)));
  assert.throws(() => validatePhotoFile(badH), /128×100.*128×72/s);

  const okSmall = join(tmpDir, 'ok-limit.png');
  writeFileSync(okSmall, encodePng(256, 144, new Uint8Array(256 * 144 * 3)));
  assert.throws(() => validatePhotoFile(okSmall, { maxPixels: 128 * 72 }), /trop grande|plafond|limite/i);
});

test('fit : analyse les presets et dimensions, rejette les cibles invalides', () => {
  assert.deepEqual(parseFitTarget('quick'), { width: 256, height: 144 });
  assert.deepEqual(parseFitTarget('720p'), { width: 1280, height: 720 });
  assert.deepEqual(parseFitTarget('1080p'), { width: 1920, height: 1080 });
  assert.deepEqual(parseFitTarget('384x216'), { width: 384, height: 216 });
  assert.deepEqual(parseFitTarget('128×72'), { width: 128, height: 72 });
  assert.throws(() => parseFitTarget('100x100'), /multiple positif de 128×72/i);
  assert.throws(() => parseFitTarget('invalid'), /format --fit/i);
  assert.throws(() => parseFitTarget('0x72'), /positif|multiple/i);
});

test('préparation isolée (--fit) : recadre un PNG de dimensions non multiples sans modifier l’original (si sips disponible)', () => {
  const src = join(tmpDir, 'wide-300x200.png');
  const srcBytes = encodePng(300, 200, new Uint8Array(randomBytes(300 * 200 * 3)));
  writeFileSync(src, srcBytes);
  const beforeSha = sha256(srcBytes);
  const runOut = join(tmpDir, 'isolated-crop');
  try {
    const prepared = prepareFittedPhoto(src, { width: 128, height: 72 }, runOut);
    assert.equal(prepared.validated.width, 128);
    assert.equal(prepared.validated.height, 72);
    assert.equal(prepared.validated.tileCount, 1);
    assert.ok(prepared.preparedCopyPath.startsWith(runOut));
    assert.equal(sha256(readFileSync(src)), beforeSha);
  } catch (e) {
    assert.match((e as Error).message, /sips.*absent/i);
  }
});

test('préparation isolée (--fit) : convertit RGBA en RGB sans modifier l’original', () => {
  const pixels = new Uint8Array(128 * 72 * 4);
  for (let i = 0; i < 128 * 72; i++) {
    pixels[i * 4] = 200;
    pixels[i * 4 + 1] = 100;
    pixels[i * 4 + 2] = 50;
    pixels[i * 4 + 3] = 255;
  }
  const orig = join(tmpDir, 'orig-rgba.png');
  const origBytes = makeCustomPng(128, 72, 8, 6, 0, pixels);
  writeFileSync(orig, origBytes);
  const beforeSha = sha256(origBytes);
  const runOut = join(tmpDir, 'isolated-fit');

  const prepared = prepareFittedPhoto(orig, { width: 128, height: 72 }, runOut);
  assert.equal(prepared.validated.width, 128);
  assert.equal(prepared.validated.height, 72);
  assert.equal(prepared.validated.rgb[0], 200);
  assert.equal(prepared.validated.rgb[1], 100);
  assert.equal(prepared.validated.rgb[2], 50);
  assert.ok(prepared.preparedCopyPath.startsWith(runOut));
  assert.equal(sha256(readFileSync(orig)), beforeSha);
});

test('sortie isolée : défaut sous out/user-runs, refuse les dossiers suivis par git et out/hd', () => {
  const auto = resolveIsolatedOutDir('/tmp/Ma Photo Privée!.png');
  assert.ok(auto.startsWith(join(OUT_DIR, 'user-runs')));
  assert.ok(!auto.includes(' '));

  assert.throws(() => resolveIsolatedOutDir('/tmp/a.png', join(PROTO_ROOT, 'results')), /git|out\//i);
  assert.throws(() => resolveIsolatedOutDir('/tmp/a.png', join(PROTO_ROOT, 'fixtures')), /git|out\//i);
  assert.throws(() => resolveIsolatedOutDir('/tmp/a.png', join(REPO_ROOT, 'web')), /git|out\//i);
  assert.throws(() => resolveIsolatedOutDir('/tmp/a.png', join(OUT_DIR, 'hd')), /référence|out\/hd/i);

  const allowedInsideOut = resolveIsolatedOutDir('/tmp/a.png', join(OUT_DIR, 'custom-essai'));
  assert.equal(allowedInsideOut, join(OUT_DIR, 'custom-essai'));
  const allowedOutsideRepo = resolveIsolatedOutDir('/tmp/a.png', join(tmpDir, 'external-out'));
  assert.equal(allowedOutsideRepo, join(tmpDir, 'external-out'));
});

test('CLI, prérequis et estimation de temps', () => {
  const a = parseHdRunArgs(['--user', '/photos/p.png', '--fit', 'quick', '--check'], {});
  assert.equal(a.userMode, true);
  assert.equal(a.photoPath, '/photos/p.png');
  assert.equal(a.fit, 'quick');
  assert.equal(a.checkOnly, true);

  const b = parseHdRunArgs(['/photos/p.png'], {});
  assert.equal(b.userMode, true);
  assert.equal(b.photoPath, '/photos/p.png');

  const c = parseHdRunArgs([], { HD_PHOTO: '/photos/env.png' });
  assert.equal(c.userMode, true);
  assert.equal(c.photoPath, '/photos/env.png');

  const d = parseHdRunArgs([], {});
  assert.equal(d.userMode, false);
  assert.equal(d.photoPath, undefined);

  assert.throws(() => parseHdRunArgs(['--user'], {}), /photo/i);
  assert.throws(() => parseHdRunArgs(['--unknown-flag'], {}), /option inconnue/i);

  const missing = checkHdPrerequisites({
    wasm: join(tmpDir, 'missing.wasm'),
    zkey: join(tmpDir, 'missing.zkey'),
    vkey: join(FIXTURES_DIR, 'hd-vkey.json'),
    mode: 'legacy',
  });
  assert.equal(missing.length, 2);
  assert.ok(missing.some((m) => /hd:build/.test(m)));
  assert.ok(missing.some((m) => /hd:setup/.test(m)));

  const est4 = estimateRunTime(4, 'native', 1);
  const est225 = estimateRunTime(225, 'native', 1);
  assert.ok(est4.maxSeconds < est225.minSeconds);
  assert.match(est225.label, /min/);
});

test('parcours local complet sur photo utilisateur (petit circuit 16×8) : original préservé, sortie isolée, zéro secret, simulation explicite', async () => {
  const rgb = new Uint8Array(randomBytes(SMALL.width * SMALL.height * 3));
  const inputFile = join(tmpDir, 'private-photo.png');
  const origPng = encodePng(SMALL.width, SMALL.height, rgb);
  writeFileSync(inputFile, origPng);
  const origSha = sha256(origPng);

  const runOut = join(tmpDir, 'mini-run-out');
  mkdirSync(runOut, { recursive: true });
  const agency = z.newKeyPair();
  const secrets = newHdSecrets(z);
  const logs: string[] = [];

  const { report, files } = await runLocalHdPipeline({
    photo: validatePhotoFile(inputFile, { tileW: SMALL.tileW, tileH: SMALL.tileH, logBlock: SMALL.logBlock }),
    outDir: runOut,
    pool: { wasm: setup.wasm, zkey: setup.zkey, mode: 'native', processes: 1, inFlight: 2 },
    vkey: setup.vkey,
    z,
    agency,
    secrets,
    onLog: (line) => logs.push(line),
  });

  // Original untouched
  assert.equal(sha256(readFileSync(inputFile)), origSha);

  // Isolated outputs exist
  assert.ok(existsSync(files.offerPath));
  assert.ok(existsSync(files.previewPath));
  assert.ok(existsSync(files.decryptedPath));
  assert.ok(existsSync(files.reportPath));
  assert.ok(files.reportPath.startsWith(runOut));

  // Simulation clearly indicated
  assert.equal(report.simulation.localOnly, true);
  assert.equal(report.simulation.networkRequests, 0);
  assert.equal(report.simulation.stellarTransaction, false);

  // Recovery & adaptive refusals verified
  assert.equal(report.recovered.identicalRgb, true);
  assert.equal(report.recovered.otherAgencyKeyRefused, true);
  assert.equal(report.refusals.swappedTiles, 'tile 0: out of place');
  assert.equal(report.refusals.omittedLastTile, 'tile count differs');
  assert.equal(report.refusals.duplicatedTile, 'tile 3: out of place');
  assert.equal(report.refusals.alteredCiphertext, 'tile 3: ciphertext does not match its commitment');
  assert.match(report.refusals.previewOnePixelChanged, /preview differs from the one shown/);
  assert.equal(report.refusals.otherAgency, 'sealed for another recipient');
  assert.equal(report.refusals.otherTerms, 'tile 0: sale binding differs');
  assert.equal(report.refusals.otherNetwork, 'tile 0: sale binding differs');

  // Zero secret printed or written anywhere
  const forbidden = [
    secrets.keySecret.toString(),
    secrets.keySecret.toString(16),
    secrets.eph.sk.toString(),
    secrets.eph.sk.toString(16),
    agency.sk.toString(),
    agency.sk.toString(16),
  ];
  const artifacts = [
    logs.join('\n'),
    readFileSync(files.reportPath, 'utf8'),
    readFileSync(files.offerPath, 'utf8'),
  ];
  for (const text of artifacts) {
    for (const secret of forbidden) {
      assert.ok(!text.includes(secret), `secret leaked into output`);
    }
  }
});

test('CLI hd-run.ts : --help et rejet propre des entrées invalides et sorties suivies par git', () => {
  const script = join(PROTO_ROOT, 'scripts', 'hd-run.ts');
  const help = execFileSync(process.execPath, [script, '--help'], { encoding: 'utf8' });
  assert.match(help, /pnpm hd:try/);
  assert.match(help, /simulation locale/i);
  assert.match(help, /out\/user-runs/);

  const badJpg = join(tmpDir, 'cli-bad.jpg');
  writeFileSync(badJpg, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]));
  assert.throws(
    () => execFileSync(process.execPath, [script, '--user', badJpg, '--check'], { encoding: 'utf8', stdio: 'pipe' }),
    (err: unknown) => {
      const e = err as { status?: number; stderr?: string };
      return e.status === 1 && /JPEG/i.test(e.stderr ?? '') && /--fit/.test(e.stderr ?? '');
    },
  );

  const okPng = join(tmpDir, 'cli-ok.png');
  writeFileSync(okPng, encodePng(128, 72, new Uint8Array(128 * 72 * 3)));
  assert.throws(
    () =>
      execFileSync(process.execPath, [script, '--user', okPng, '--out', join(PROTO_ROOT, 'results'), '--check'], {
        encoding: 'utf8',
        stdio: 'pipe',
      }),
    (err: unknown) => {
      const e = err as { status?: number; stderr?: string };
      return e.status === 1 && /git|out\//i.test(e.stderr ?? '');
    },
  );

  const badTxt = join(tmpDir, 'not-an-image.txt');
  writeFileSync(badTxt, 'plain text');
  assert.throws(
    () =>
      execFileSync(process.execPath, [script, '--user', badTxt, '--fit', 'quick', '--check'], {
        encoding: 'utf8',
        stdio: 'pipe',
      }),
    (err: unknown) => {
      const e = err as { status?: number; stderr?: string };
      return e.status === 1 && /format d’image non reconnu/i.test(e.stderr ?? '');
    },
  );
});

test('prérequis clone neuf (hd-run) : signale circom, hd:try:setup, cache cargo et convertisseur --fit', () => {
  const missingWasm = join(tmpDir, 'absent.wasm');
  const missingZkey = join(tmpDir, 'absent.zkey');
  const missingBin = join(tmpDir, 'absent-prover');

  const noTools = checkUserTrialPrerequisites({
    wasm: missingWasm,
    zkey: missingZkey,
    mode: 'native',
    nativeProverPath: missingBin,
    fitNeedsConverter: { width: 256, height: 144, photoPath: '/tmp/a.jpg' },
    probes: {
      hasCircom: () => false,
      hasCargo: () => false,
      hasOfflineCargoCache: () => false,
      hasSips: () => false,
      hasFfmpeg: () => false,
    },
  });
  assert.equal(noTools.length, 4);
  assert.ok(noTools.some((m) => /circom/i.test(m) && /pnpm hd:build/.test(m)));
  assert.ok(noTools.some((m) => /powersOfTau28_hez_final_19\.ptau/.test(m) && /pnpm hd:try:setup/.test(m)));
  assert.ok(noTools.some((m) => /HD_PROVER=legacy/.test(m)));
  assert.ok(noTools.some((m) => /sips.*ffmpeg/i.test(m)));

  const missingCargoCache = checkUserTrialPrerequisites({
    wasm: setup.wasm,
    zkey: setup.zkey,
    mode: 'native',
    nativeProverPath: missingBin,
    fitNeedsConverter: { width: 256, height: 144, photoPath: '/tmp/a.jpg' },
    probes: {
      hasCargo: () => true,
      hasOfflineCargoCache: () => false,
      hasSips: () => false,
      hasFfmpeg: () => true,
    },
  });
  assert.equal(missingCargoCache.length, 1);
  assert.match(missingCargoCache[0]!, /cargo fetch --locked --manifest-path prover\/Cargo\.toml/);

  const readyOffline = checkUserTrialPrerequisites({
    wasm: setup.wasm,
    zkey: setup.zkey,
    mode: 'native',
    nativeProverPath: missingBin,
    fitNeedsConverter: { width: 256, height: 144, photoPath: '/tmp/a.jpg' },
    probes: {
      hasCargo: () => true,
      hasOfflineCargoCache: () => true,
      hasSips: () => false,
      hasFfmpeg: () => true,
    },
  });
  assert.deepEqual(readyOffline, []);
});

test('hd-run : dérivation locale de la clé de vérification depuis la zkey et secours ffmpeg pour --fit', async () => {
  const derivedVkey = await loadLocalTrialVkey(setup.zkey);
  assert.deepEqual(derivedVkey, setup.vkey);

  const exactRgba = makeCustomPng(256, 144, 8, 6, 0);
  assert.equal(needsExternalFitConverter(exactRgba, 'png', { width: 256, height: 144 }), false);
  const wrongSizePng = encodePng(300, 200, new Uint8Array(randomBytes(300 * 200 * 3)));
  assert.equal(needsExternalFitConverter(wrongSizePng, 'png', { width: 256, height: 144 }), true);
  assert.equal(needsExternalFitConverter(Buffer.from([0xff, 0xd8, 0xff]), 'jpeg', { width: 256, height: 144 }), true);

  const src = join(tmpDir, 'ffmpeg-src-300x200.png');
  writeFileSync(src, wrongSizePng);
  const beforeSha = sha256(wrongSizePng);

  assert.throws(
    () =>
      prepareFittedPhotoWithFallback(src, { width: 256, height: 144 }, join(tmpDir, 'no-conv'), {
        hasSips: () => false,
        hasFfmpeg: () => false,
      }),
    /sips.*ffmpeg/i,
  );

  let ffmpegAvailable = false;
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    ffmpegAvailable = true;
  } catch {
    ffmpegAvailable = false;
  }
  if (ffmpegAvailable) {
    const outDir = join(tmpDir, 'ffmpeg-out');
    const prepared = prepareFittedPhotoWithFallback(src, { width: 256, height: 144 }, outDir, {
      hasSips: () => false,
      hasFfmpeg: () => true,
    });
    assert.equal(prepared.validated.width, 256);
    assert.equal(prepared.validated.height, 144);
    assert.equal(prepared.validated.tileCount, 4);
    assert.ok(prepared.preparedCopyPath.startsWith(outDir));
    assert.equal(sha256(readFileSync(src)), beforeSha);
  }
});
