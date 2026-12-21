// Real-photo input for the HD run, not committed: NASA AS11-40-5903 (Buzz Aldrin, Apollo 11), public domain,
// https://commons.wikimedia.org/wiki/File:Aldrin_Apollo_11_original.jpg
// Downloads the JPEG once (pinned SHA-256), then macOS `sips` resamples it to 1920 wide and crops 1920×1080.
// Any other 1920×1080 8-bit RGB PNG can be used instead: HD_PHOTO=/path/photo.png pnpm hd:run
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePngRgb } from '../src/png.ts';
import { OUT_DIR } from '../src/paths.ts';

const SOURCE_URL = 'https://upload.wikimedia.org/wikipedia/commons/9/98/Aldrin_Apollo_11_original.jpg';
const SOURCE_SHA256 = '17c8216d846ff88b8e8ec8053418cae46028ee95d54c39e21c3b40de125110de';
export const HD_PHOTO_DEFAULT = join(OUT_DIR, 'hd', 'aldrin-1920x1080.png');

const dir = join(OUT_DIR, 'hd');
mkdirSync(dir, { recursive: true });
const jpg = join(dir, 'aldrin-source.jpg');
if (!existsSync(jpg)) {
  const res = await fetch(SOURCE_URL, { headers: { 'user-agent': 'bellrelease-prototype-c/0.1' } });
  if (!res.ok) throw new Error(`download failed: ${res.status}`);
  writeFileSync(jpg, Buffer.from(await res.arrayBuffer()));
}
const sha = createHash('sha256').update(readFileSync(jpg)).digest('hex');
if (sha !== SOURCE_SHA256) throw new Error(`source SHA-256 mismatch: ${sha}`);

const wide = join(dir, 'aldrin-1920.png');
execFileSync('sips', ['-s', 'format', 'png', '--resampleWidth', '1920', jpg, '--out', wide], { stdio: 'pipe' });
execFileSync('sips', ['-c', '1080', '1920', '--cropOffset', '120', '0', wide, '--out', HD_PHOTO_DEFAULT], { stdio: 'pipe' });
const png = readFileSync(HD_PHOTO_DEFAULT);
const { width, height } = decodePngRgb(png);
console.log(JSON.stringify({ photo: HD_PHOTO_DEFAULT, width, height, sourceSha256: sha, pngSha256: createHash('sha256').update(png).digest('hex') }));
