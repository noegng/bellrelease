// HD local run on a real photo, with fresh secrets and measured time and memory:
//   agency keygen (simulated) → seller seals tiles under one release secret → proves every tile
//   → agency verifies the whole offer locally (+ adaptive refusals)
//   → keySecret revealed in memory (simulated, no Stellar tx, no network) → agency decrypts and compares RGB.
// Usage:
//   pnpm hd:try /chemin/photo.png                    isolated user trial under out/user-runs/...
//   pnpm hd:try /chemin/photo.jpg --fit quick        isolated 256×144 copy (4 tiles), original untouched
//   pnpm hd:try /chemin/photo.png --check            validate format, dimensions, prerequisites & time
//   pnpm hd:run                                      reference 1920×1080 Aldrin run → out/hd/ & results/
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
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
  type ValidatedPhoto,
} from '../src/hd/photo.ts';
import { poolFromEnv } from '../src/hd/pool.ts';
import { HD_1080P, tileCount } from '../src/hd/tiles.ts';
import { BUILD_DIR, FIXTURES_DIR, OUT_DIR, PROTO_ROOT } from '../src/paths.ts';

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
    'Garanties locales :',
    '  - Original jamais modifié ; sortie isolée dans out/user-runs/... (ignoré par git).',
    '  - Zéro requête réseau, zéro transaction Stellar ; agence, termes et révélation simulés en mémoire.',
    '  - Aucune clé secrète ni secret de libération affiché ou écrit sur disque.',
  ].join('\n');
}

function assertFileExistsForCheck(photoPath: string): { absPath: string; format: string } {
  const absPath = resolve(photoPath);
  if (!existsSync(absPath)) throw new Error(`Fichier photo introuvable : ${photoPath}`);
  const st = statSync(absPath);
  if (!st.isFile()) throw new Error(`Le chemin indiqué n’est pas un fichier régulier : ${photoPath}`);
  if (st.size === 0) throw new Error(`Fichier photo vide (0 octet) : ${photoPath}`);
  return { absPath, format: detectImageFormat(readFileSync(absPath)) };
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
  const missing = checkHdPrerequisites({ wasm, zkey, vkey: vkeyPath, mode: pool.mode });

  if (args.userMode) {
    const photoArg = args.photoPath!;
    const outDir = resolveIsolatedOutDir(photoArg, args.outDir);

    if (args.checkOnly) {
      let dims: { width: number; height: number };
      let modeLabel: string;
      if (args.fit) {
        dims = parseFitTarget(args.fit);
        const src = assertFileExistsForCheck(photoArg);
        modeLabel = `copie isolée via --fit (${src.format.toUpperCase()} → PNG RGB 8 bits ${dims.width}×${dims.height}, original intact)`;
      } else {
        const v = validatePhotoFile(photoArg);
        dims = { width: v.width, height: v.height };
        modeLabel = `lecture directe PNG RGB 8 bits ${dims.width}×${dims.height} (original intact)`;
      }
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

    if (missing.length > 0) {
      throw new Error(`Prérequis manquants :\n  - ${missing.join('\n  - ')}`);
    }

    let validated: ValidatedPhoto;
    let preparedCopy: { path: string; sourceFormat: string; sourceSha256: string; note: string } | undefined;
    if (args.fit) {
      const prepared = prepareFittedPhoto(photoArg, parseFitTarget(args.fit), outDir);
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

    const vkey = JSON.parse(readFileSync(vkeyPath, 'utf8'));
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

try {
  await main();
  process.exit(process.exitCode ?? 0);
} catch (err) {
  console.error(`Erreur : ${(err as Error).message}`);
  process.exit(1);
}
