import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUILD_DIR, PROTO_ROOT } from '../paths.ts';
import type { CompiledCircuit } from '../circuit.ts';
import { checkGeometry, type HdGeometry } from './tiles.ts';

/** Public signals of one tile proof, in circuit order (10 field elements once arrays are flattened). */
export const TILE_PUBLIC_SIGNALS = [
  'tileIndex',
  'origCommitment',
  'previewCommitment',
  'ctCommitment',
  'keyLock',
  'buyerPk',
  'ephPk',
  'saleBinding',
] as const;

/** Compiles `ZkcpTile(tileW, tileH, logBlock)` with circom --O2 into build/<name>/. */
export function compileTileCircuit(opts: { name: string; geometry: HdGeometry; r1cs: boolean }): CompiledCircuit {
  const g = opts.geometry;
  checkGeometry(g);
  const dir = join(BUILD_DIR, opts.name);
  mkdirSync(dir, { recursive: true });
  const main = join(dir, `${opts.name}.circom`);
  writeFileSync(
    main,
    `pragma circom 2.2.3;\ninclude "${join(PROTO_ROOT, 'circuits/zkcp_tile_lib.circom')}";\n` +
      `component main {public [${TILE_PUBLIC_SIGNALS.join(', ')}]} = ZkcpTile(${g.tileW}, ${g.tileH}, ${g.logBlock});\n`,
  );
  const args = [main, '--wasm', '--O2', '-o', dir, '-l', join(PROTO_ROOT, 'node_modules')];
  if (opts.r1cs) args.push('--r1cs');
  execFileSync('circom', args, { stdio: 'pipe' });
  return { wasm: join(dir, `${opts.name}_js`, `${opts.name}.wasm`), r1cs: join(dir, `${opts.name}.r1cs`), dir };
}
