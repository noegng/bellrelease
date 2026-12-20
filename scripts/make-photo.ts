// Rebuilds fixtures/amara-original.png and fixtures/amara-retouched.png from scripts/lib/photo.ts.
import { writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderPhoto, retouchedPhoto, type Photo } from './lib/photo.js';
import { encodePng } from './lib/png.js';
import { bytesToHex, sha256 } from './lib/pq-core.js';

const FIXTURES = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');

async function write(name: string, photo: Photo): Promise<void> {
  const png = encodePng(photo.width, photo.height, photo.rgb);
  await writeFile(resolve(FIXTURES, name), png);
  console.log(`${name}  ${png.length} B  sha256 ${bytesToHex(await sha256(png))}`);
}

await write('amara-original.png', renderPhoto());
await write('amara-retouched.png', retouchedPhoto());
