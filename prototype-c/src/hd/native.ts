// Client of the native Groth16 prover (prover/, arkworks). Circom witnesses are computed with snarkjs (same
// wasm as the snarkjs prover) in worker threads, then sent over the child's stdin; each proof comes back as
// one JSON line in snarkjs format, in the order the witnesses were written. Witnesses never touch the disk.
import { execFileSync, spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Worker } from 'node:worker_threads';
import type { Groth16ProofJson } from 'snarkjs';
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

type Pending = { resolve(v: Proof): void; reject(e: Error): void };

export async function startNativeProver(o: { wasm: string; zkey: string; threads?: number; witnessWorkers?: number }): Promise<NativeProver> {
  const child = spawn(buildNativeProver(), [o.zkey], {
    stdio: ['pipe', 'pipe', 'inherit'],
    env: { ...process.env, ...(o.threads ? { RAYON_NUM_THREADS: String(o.threads) } : {}) },
  });
  const lines = createInterface({ input: child.stdout });
  const proving: Pending[] = [];
  let first = true;
  const started = new Promise((ready, failed) => {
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
  await started;

  const workers = Array.from({ length: o.witnessWorkers ?? 1 }, () => new Worker(new URL('./witness-worker.ts', import.meta.url), { workerData: { wasm: o.wasm } }));
  const busy = new Map(workers.map((w) => [w, 0]));
  const witnessing = new Map<number, Pending>();
  let nextId = 0;
  for (const w of workers) {
    w.on('message', (m: { id: number; wtns?: Uint8Array; error?: string }) => {
      busy.set(w, busy.get(w)! - 1);
      const p = witnessing.get(m.id)!;
      witnessing.delete(m.id);
      if (m.error) return p.reject(new Error(m.error));
      const len = Buffer.alloc(4);
      len.writeUInt32LE(m.wtns!.length);
      proving.push(p); // answers come back in write order
      child.stdin.write(len);
      child.stdin.write(m.wtns!);
    });
  }
  const prove = (input: Record<string, unknown>) =>
    new Promise<Proof>((resolve, reject) => {
      const w = workers.reduce((a, b) => (busy.get(b)! < busy.get(a)! ? b : a));
      busy.set(w, busy.get(w)! + 1);
      const id = nextId++;
      witnessing.set(id, { resolve, reject });
      w.postMessage({ id, input });
    });
  const close = () => {
    child.stdin.end();
    for (const w of workers) void w.terminate();
  };
  return { prove, close, pid: child.pid! };
}
