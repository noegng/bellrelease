// Client of the native Groth16 prover (prover/, arkworks). The circom witness is computed here with
// snarkjs (same wasm as the snarkjs prover), then sent over the child's stdin; each proof comes back as one
// JSON line in snarkjs format, in request order. Witnesses never touch the disk. The next witness is
// computed while the child proves the previous one.
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { wtns, type Groth16ProofJson } from 'snarkjs';
import { PROTO_ROOT } from '../paths.ts';

export const NATIVE_PROVER = join(PROTO_ROOT, 'prover/target/release/tile-prover');

type Proof = { proof: Groth16ProofJson; publicSignals: string[] };
export interface NativeProver {
  prove(input: Record<string, unknown>): Promise<Proof>;
  close(): void;
  pid: number;
}

/** (Re)builds prover/ with the installed Rust toolchain and the crates already in the local cargo cache. */
export function buildNativeProver(): string {
  execFileSync('cargo', ['build', '--release', '--offline', '--quiet'], { cwd: join(PROTO_ROOT, 'prover'), stdio: 'inherit' });
  return NATIVE_PROVER;
}

export async function startNativeProver(o: { wasm: string; zkey: string; threads?: number }): Promise<NativeProver> {
  const child = spawn(buildNativeProver(), [o.zkey], {
    stdio: ['pipe', 'pipe', 'inherit'],
    env: { ...process.env, ...(o.threads ? { RAYON_NUM_THREADS: String(o.threads) } : {}) },
  });
  const lines = createInterface({ input: child.stdout });
  const proving: { resolve(v: Proof): void; reject(e: Error): void }[] = [];
  let first = true;
  await new Promise((ready, failed) => {
    lines.on('line', (line) => {
      const m = JSON.parse(line);
      if (first) return (first = false), ready(m);
      const p = proving.shift()!;
      if (m.error) p.reject(new Error(`native prover: ${m.error}`));
      else p.resolve(m);
    });
    child.on('exit', (code) => {
      const e = new Error(`native prover exited (${code})`);
      failed(e);
      for (const p of proving.splice(0)) p.reject(e);
    });
  });

  const wasm = { type: 'mem' as const, data: readFileSync(o.wasm) };
  // Witnesses are computed one at a time, in request order, so the child's answers match the requests.
  let queue: Promise<unknown> = Promise.resolve();
  const prove = (input: Record<string, unknown>) =>
    new Promise<Proof>((resolve, reject) => {
      queue = queue.then(async () => {
        const out: { type: 'mem'; data?: Uint8Array } = { type: 'mem' };
        try {
          await wtns.calculate(input, wasm, out);
        } catch (e) {
          return reject(e as Error);
        }
        const len = Buffer.alloc(4);
        len.writeUInt32LE(out.data!.length);
        proving.push({ resolve, reject });
        child.stdin.write(len);
        child.stdin.write(out.data!);
      });
    });
  return { prove, close: () => child.stdin.end(), pid: child.pid! };
}
