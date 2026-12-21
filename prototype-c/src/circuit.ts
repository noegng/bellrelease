import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUILD_DIR, PROTO_ROOT } from './paths.ts';

export const PUBLIC_SIGNALS = [
  'origCommitment',
  'previewCommitment',
  'ctCommitment',
  'keyLock',
  'buyerPk',
  'ephPk',
  'offerBinding',
] as const;

export interface CompiledCircuit {
  wasm: string;
  r1cs: string;
  dir: string;
}

/** Compiles `ZkcpPhoto(width, height)` with circom --O2 into build/<name>/. */
export function compileCircuit(opts: { name: string; width: number; height: number; r1cs: boolean }): CompiledCircuit {
  const dir = join(BUILD_DIR, opts.name);
  mkdirSync(dir, { recursive: true });
  const main = join(dir, `${opts.name}.circom`);
  writeFileSync(
    main,
    `pragma circom 2.2.3;\ninclude "${join(PROTO_ROOT, 'circuits/zkcp_photo_lib.circom')}";\n` +
      `component main {public [${PUBLIC_SIGNALS.join(', ')}]} = ZkcpPhoto(${opts.width}, ${opts.height});\n`,
  );
  const args = [main, '--wasm', '--O2', '-o', dir, '-l', join(PROTO_ROOT, 'node_modules')];
  if (opts.r1cs) args.push('--r1cs');
  execFileSync('circom', args, { stdio: 'pipe' });
  return { wasm: join(dir, `${opts.name}_js`, `${opts.name}.wasm`), r1cs: join(dir, `${opts.name}.r1cs`), dir };
}
