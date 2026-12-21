// Validation and non-destructive local preparation of user-supplied photos for the HD tile circuit.
// The original file is never modified; any prepared working copy lives inside an isolated output folder.
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { encodePng } from '../../../scripts/lib/png.ts';
import { OUT_DIR, REPO_ROOT } from '../paths.ts';
import { decodePngRgb } from '../png.ts';
import { HD_1080P, tileCount, type HdGeometry } from './tiles.ts';

export type ImageFormat = 'png' | 'jpeg' | 'webp' | 'gif' | 'bmp' | 'tiff' | 'heic' | 'unknown';

export interface PngHeader {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  interlace: number;
}

export interface ValidatedPhoto {
  originalPath: string;
  width: number;
  height: number;
  geometry: HdGeometry;
  tileCount: number;
  rgb: Uint8Array;
  pngSha256: string;
  rgbSha256: string;
}

export interface PreparedPhoto {
  validated: ValidatedPhoto;
  preparedCopyPath: string;
  sourcePath: string;
  sourceFormat: ImageFormat;
  sourceSha256: string;
  note: string;
}

export const FIT_PRESETS: Record<string, { width: number; height: number }> = {
  quick: { width: 256, height: 144 },
  '720p': { width: 1280, height: 720 },
  '1080p': { width: 1920, height: 1080 },
};

const PNG_SIG = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
const DEFAULT_MAX_PIXELS = 3840 * 2160;
const COLOR_LABELS: Record<number, string> = {
  0: 'niveaux de gris',
  2: 'RGB',
  3: 'palette indexée',
  4: 'niveaux de gris avec canal alpha',
  6: 'RGBA (canal alpha présent)',
};

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function isInside(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function fitHint(photoPath: string): string {
  return `Option : relancer avec --fit quick (256×144, 4 tuiles) ou --fit 1920x1080 pour préparer une copie isolée sans modifier ${basename(photoPath)}.`;
}

export function detectImageFormat(bytes: Uint8Array): ImageFormat {
  const b = Buffer.from(bytes);
  if (b.length >= 8 && b.subarray(0, 8).equals(PNG_SIG)) return 'png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (b.length >= 6 && (b.toString('ascii', 0, 6) === 'GIF87a' || b.toString('ascii', 0, 6) === 'GIF89a')) return 'gif';
  if (b.length >= 2 && b[0] === 0x42 && b[1] === 0x4d) return 'bmp';
  if (b.length >= 4 && ((b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a && b[3] === 0x00) || (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0x00 && b[3] === 0x2a))) return 'tiff';
  if (b.length >= 12 && b.toString('ascii', 4, 8) === 'ftyp') {
    const brand = b.toString('ascii', 8, 12);
    if (['heic', 'heix', 'mif1', 'msf1', 'avif'].includes(brand)) return 'heic';
  }
  return 'unknown';
}

export function inspectPngHeader(bytes: Uint8Array): PngHeader {
  const b = Buffer.from(bytes);
  if (b.length < 33 || !b.subarray(0, 8).equals(PNG_SIG)) throw new Error('en-tête PNG invalide ou tronqué');
  const len = b.readUInt32BE(8);
  const type = b.toString('ascii', 12, 16);
  if (type !== 'IHDR' || len !== 13) throw new Error('bloc IHDR PNG invalide ou corrompu');
  return {
    width: b.readUInt32BE(16),
    height: b.readUInt32BE(20),
    bitDepth: b[24]!,
    colorType: b[25]!,
    interlace: b[28]!,
  };
}

function assertReadableFile(photoPath: string): { absPath: string; bytes: Buffer } {
  const absPath = resolve(photoPath);
  if (!existsSync(absPath)) throw new Error(`Fichier photo introuvable : ${photoPath}`);
  const st = statSync(absPath);
  if (!st.isFile()) throw new Error(`Le chemin indiqué n’est pas un fichier régulier (dossier ou périphérique) : ${photoPath}`);
  if (st.size === 0) throw new Error(`Fichier photo vide (0 octet) : ${photoPath}`);
  return { absPath, bytes: readFileSync(absPath) };
}

export function validatePhotoFile(
  photoPath: string,
  opts: { tileW?: number; tileH?: number; logBlock?: number; maxPixels?: number } = {},
): ValidatedPhoto {
  const tileW = opts.tileW ?? HD_1080P.tileW;
  const tileH = opts.tileH ?? HD_1080P.tileH;
  const logBlock = opts.logBlock ?? HD_1080P.logBlock;
  const maxPixels = opts.maxPixels ?? DEFAULT_MAX_PIXELS;
  const { absPath, bytes } = assertReadableFile(photoPath);
  const fmt = detectImageFormat(bytes);
  if (fmt !== 'png') {
    const label = fmt === 'unknown' ? 'inconnu' : fmt.toUpperCase();
    throw new Error(
      `Format non supporté directement (${label}) : le circuit ZK prouve uniquement un PNG RGB 8 bits non entrelacé. ${fitHint(absPath)}`,
    );
  }
  const h = inspectPngHeader(bytes);
  if (h.bitDepth !== 8) {
    throw new Error(`PNG ${h.bitDepth} bits non supporté : seul le PNG RGB 8 bits non entrelacé est accepté. ${fitHint(absPath)}`);
  }
  if (h.colorType !== 2) {
    const kind = COLOR_LABELS[h.colorType] ?? `type couleur ${h.colorType}`;
    throw new Error(`PNG ${kind} non supporté directement : seul le PNG RGB 8 bits (sans alpha) est accepté. ${fitHint(absPath)}`);
  }
  if (h.interlace !== 0) {
    throw new Error(`PNG entrelacé non supporté : convertir en PNG RGB 8 bits non entrelacé. ${fitHint(absPath)}`);
  }
  if (h.width <= 0 || h.height <= 0 || h.width % tileW !== 0 || h.height % tileH !== 0) {
    throw new Error(
      `Dimensions invalides (${h.width}×${h.height}) : doivent être des multiples exacts de ${tileW}×${tileH} ` +
        `(ex. 128×72, 256×144, 1280×720, 1920×1080). ${fitHint(absPath)}`,
    );
  }
  if (h.width * h.height > maxPixels) {
    throw new Error(
      `Image trop grande (${h.width}×${h.height}, limite ${maxPixels.toLocaleString('en-US')} pixels) : utiliser --fit 1920x1080.`,
    );
  }
  let decoded: ReturnType<typeof decodePngRgb>;
  try {
    decoded = decodePngRgb(bytes);
  } catch (e) {
    throw new Error(`PNG invalide ou corrompu (${(e as Error).message})`);
  }
  const geometry: HdGeometry = { width: decoded.width, height: decoded.height, tileW, tileH, logBlock };
  return {
    originalPath: absPath,
    width: decoded.width,
    height: decoded.height,
    geometry,
    tileCount: tileCount(geometry),
    rgb: decoded.rgb,
    pngSha256: sha256(bytes),
    rgbSha256: sha256(decoded.rgb),
  };
}

export function parseFitTarget(
  spec: string,
  tileW = HD_1080P.tileW,
  tileH = HD_1080P.tileH,
): { width: number; height: number } {
  const key = spec.trim().toLowerCase();
  const preset = FIT_PRESETS[key];
  if (preset) return preset;
  const m = /^(\d+)[x×](\d+)$/.exec(key);
  if (!m) {
    throw new Error(`Format --fit invalide (« ${spec} ») : utiliser quick, 720p, 1080p ou <largeur>x<hauteur> (ex. 256x144).`);
  }
  const width = Number(m[1]);
  const height = Number(m[2]);
  if (width <= 0 || height <= 0 || width % tileW !== 0 || height % tileH !== 0) {
    throw new Error(`Cible --fit invalide (${width}×${height}) : doit être un multiple positif de ${tileW}×${tileH}.`);
  }
  if (width * height > DEFAULT_MAX_PIXELS) {
    throw new Error(`Cible --fit trop grande (${width}×${height}) : limite 3840×2160.`);
  }
  return { width, height };
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

const BPP_BY_COLOR: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };

/** Pure-Node conversion of 8-bit non-interlaced PNG (RGB, RGBA, Gray, Gray+Alpha) to RGB bytes. */
function decodePngAny8BitToRgb(bytes: Buffer): { width: number; height: number; rgb: Uint8Array } | null {
  const h = inspectPngHeader(bytes);
  if (h.bitDepth !== 8 || h.interlace !== 0) return null;
  const bpp = BPP_BY_COLOR[h.colorType] ?? 0;
  if (bpp === 0) return null;
  const idat: Buffer[] = [];
  for (let off = 8; off < bytes.length; ) {
    const len = bytes.readUInt32BE(off);
    const type = bytes.toString('latin1', off + 4, off + 8);
    if (type === 'IDAT') idat.push(bytes.subarray(off + 8, off + 8 + len));
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  const stride = h.width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  if (raw.length !== (stride + 1) * h.height) throw new Error('longueur de données PNG inattendue');
  const flat = new Uint8Array(stride * h.height);
  for (let y = 0; y < h.height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? flat[y * stride + x - bpp]! : 0;
      const b = y > 0 ? flat[(y - 1) * stride + x]! : 0;
      const c = x >= bpp && y > 0 ? flat[(y - 1) * stride + x - bpp]! : 0;
      const pred = [0, a, b, (a + b) >> 1, paeth(a, b, c)][filter];
      if (pred === undefined) throw new Error(`filtre PNG inconnu (${filter})`);
      flat[y * stride + x] = (line[x]! + pred) & 0xff;
    }
  }
  if (bpp === 3) return { width: h.width, height: h.height, rgb: flat };
  const pixels = h.width * h.height;
  const rgb = new Uint8Array(pixels * 3);
  for (let i = 0; i < pixels; i++) {
    if (bpp === 4) {
      const a = flat[i * 4 + 3]!;
      rgb[i * 3] = Math.round((flat[i * 4]! * a) / 255);
      rgb[i * 3 + 1] = Math.round((flat[i * 4 + 1]! * a) / 255);
      rgb[i * 3 + 2] = Math.round((flat[i * 4 + 2]! * a) / 255);
    } else if (bpp === 1) {
      rgb[i * 3] = rgb[i * 3 + 1] = rgb[i * 3 + 2] = flat[i]!;
    } else {
      const g = Math.round((flat[i * 2]! * flat[i * 2 + 1]!) / 255);
      rgb[i * 3] = rgb[i * 3 + 1] = rgb[i * 3 + 2] = g;
    }
  }
  return { width: h.width, height: h.height, rgb };
}

function readSipsSize(absPath: string): { width: number; height: number } {
  const out = execFileSync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', absPath], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const w = /pixelWidth:\s*(\d+)/.exec(out);
  const h = /pixelHeight:\s*(\d+)/.exec(out);
  if (!w || !h) throw new Error(`sips n’a pas pu lire les dimensions de ${basename(absPath)}`);
  return { width: Number(w[1]), height: Number(h[1]) };
}

function convertWithSips(srcPath: string, target: { width: number; height: number }, outDir: string, dstPath: string): void {
  let src: { width: number; height: number };
  try {
    src = readSipsSize(srcPath);
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    if (err.code === 'ENOENT') {
      throw new Error(
        `Outil macOS « sips » absent pour --fit : convertir manuellement en PNG RGB 8 bits ${target.width}×${target.height}, ` +
          `par ex. ffmpeg -i "${srcPath}" -vf "scale=${target.width}:${target.height}:force_original_aspect_ratio=increase,crop=${target.width}:${target.height}" -pix_fmt rgb24 photo-rgb.png`,
      );
    }
    throw new Error(`Impossible de lire l’image avec sips : ${(e as Error).message}`);
  }
  const scale = Math.max(target.width / src.width, target.height / src.height);
  const scaledW = Math.max(target.width, Math.round(src.width * scale));
  const scaledH = Math.max(target.height, Math.round(src.height * scale));
  const tmpPng = join(outDir, `.sips-scaled-${randomBytes(4).toString('hex')}.png`);
  try {
    execFileSync('sips', ['-s', 'format', 'png', '-z', String(scaledH), String(scaledW), srcPath, '--out', tmpPng], { stdio: 'pipe' });
    const offY = Math.floor((scaledH - target.height) / 2);
    const offX = Math.floor((scaledW - target.width) / 2);
    execFileSync('sips', ['-c', String(target.height), String(target.width), '--cropOffset', String(offY), String(offX), tmpPng, '--out', dstPath], {
      stdio: 'pipe',
    });
  } finally {
    rmSync(tmpPng, { force: true });
  }
  const produced = readFileSync(dstPath);
  const header = inspectPngHeader(produced);
  if (header.colorType !== 2) {
    const normalized = decodePngAny8BitToRgb(produced);
    if (!normalized) throw new Error(`Conversion sips inattendue (type couleur ${header.colorType}, ${header.bitDepth} bits)`);
    writeFileSync(dstPath, encodePng(normalized.width, normalized.height, normalized.rgb));
  }
}

export function prepareFittedPhoto(
  photoPath: string,
  target: { width: number; height: number },
  outDir: string,
  opts: { tileW?: number; tileH?: number; logBlock?: number } = {},
): PreparedPhoto {
  const tileW = opts.tileW ?? HD_1080P.tileW;
  const tileH = opts.tileH ?? HD_1080P.tileH;
  const logBlock = opts.logBlock ?? HD_1080P.logBlock;
  if (target.width <= 0 || target.height <= 0 || target.width % tileW !== 0 || target.height % tileH !== 0) {
    throw new Error(`Cible --fit invalide (${target.width}×${target.height}) : doit être un multiple de ${tileW}×${tileH}.`);
  }
  const { absPath, bytes } = assertReadableFile(photoPath);
  const sourceFormat = detectImageFormat(bytes);
  const sourceSha256 = sha256(bytes);
  mkdirSync(outDir, { recursive: true });
  const dstPath = join(outDir, `prepared-${target.width}x${target.height}.png`);

  let usedPureNode = false;
  if (sourceFormat === 'png') {
    const h = inspectPngHeader(bytes);
    if (h.width === target.width && h.height === target.height) {
      const converted = decodePngAny8BitToRgb(bytes);
      if (converted) {
        writeFileSync(dstPath, encodePng(converted.width, converted.height, converted.rgb));
        usedPureNode = true;
      }
    }
  }
  if (!usedPureNode) convertWithSips(absPath, target, outDir, dstPath);

  const validated = validatePhotoFile(dstPath, { tileW, tileH, logBlock });
  return {
    validated,
    preparedCopyPath: dstPath,
    sourcePath: absPath,
    sourceFormat,
    sourceSha256,
    note: 'Fichier original intact ; la preuve et le déchiffrement portent sur les octets RGB de cette copie isolée.',
  };
}

export function resolveIsolatedOutDir(photoPath: string, requestedOut?: string): string {
  if (!requestedOut) {
    const iso = new Date().toISOString().slice(0, 19);
    const stamp = iso.replace(/[:.]/g, '-');
    const rawStem = basename(photoPath, extname(photoPath)).toLowerCase();
    const cleaned = rawStem.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const stem = cleaned.slice(0, 32) || 'photo';
    return join(OUT_DIR, 'user-runs', `${stamp}-${stem}-${randomBytes(2).toString('hex')}`);
  }
  const absOut = resolve(requestedOut);
  const refHdDir = join(OUT_DIR, 'hd');
  if (isInside(refHdDir, absOut)) {
    throw new Error(`Dossier de sortie refusé (${absOut}) : out/hd est réservé à la référence Aldrin.`);
  }
  if (isInside(REPO_ROOT, absOut) && !isInside(OUT_DIR, absOut)) {
    throw new Error(
      `Dossier de sortie refusé (${absOut}) : pour éviter tout fichier privé dans git, écrire sous out/ ou hors du dépôt.`,
    );
  }
  return absOut;
}
