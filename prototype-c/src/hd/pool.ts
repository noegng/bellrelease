// Tile provers for `hd:run`, `hd:bench` and the testnet HD sale, with time and memory measured the same way.
//   native: one persistent Rust prover (prover/, arkworks, all cores) fed with circom witnesses computed by
//           worker threads here.
//   cached: persistent snarkjs children that keep the zkey and the witness program in memory.
//   legacy: `groth16.fullProve` from files on every tile, as measured on 21 Dec. (reference 1 713.78 s).
// Every child keeps public parameters only; witnesses travel over IPC or pipes, never to disk. The resident
// memory of all prover processes is summed by `ps` every 250 ms, so the peak is one simultaneous sample.
import { execFileSync, fork, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import type { Groth16ProofJson } from 'snarkjs';
import { PROTO_ROOT } from '../paths.ts';
import { startNativeProver } from './native.ts';
import type { TileProver } from './offer.ts';

export interface PoolOptions {
  wasm: string;
  zkey: string;
  mode: 'native' | 'cached' | 'legacy';
  /** snarkjs child processes (cached, legacy). */
  processes: number;
  /** Proofs in flight per child; for native, tiles whose witness is computed ahead of the prover. */
  inFlight: number;
  /** Threads per prover process (ffjavascript or rayon); default one per core. */
  threads?: number;
  /** native: worker threads computing circom witnesses. */
  witnessWorkers: number;
}

export interface PoolStats {
  tileMs: number[];
  /** Highest sum of the prover processes' RSS (parent excluded) at one sampling instant. */
  poolPeakRssMiB: number;
}

type Proved = { index: number; proof: Groth16ProofJson; publicSignals: string[]; ms: number };
type Pool = { prove: TileProver; stats: PoolStats; close(): void };

function sampleRss(pids: number[], stats: PoolStats): NodeJS.Timeout {
  return setInterval(() => {
    try {
      const kib = execFileSync('ps', ['-o', 'rss=', '-p', pids.join(',')], { encoding: 'utf8' })
        .split('\n')
        .reduce((a, l) => a + (Number(l.trim()) || 0), 0);
      stats.poolPeakRssMiB = Math.max(stats.poolPeakRssMiB, Math.round(kib / 1024));
    } catch {
      /* a prover just exited */
    }
  }, 250);
}

async function nativePool(o: PoolOptions): Promise<Pool> {
  const native = await startNativeProver({ wasm: o.wasm, zkey: o.zkey, witnessWorkers: o.witnessWorkers, ...(o.threads ? { threads: o.threads } : {}) });
  const stats: PoolStats = { tileMs: [], poolPeakRssMiB: 0 };
  const sampler = sampleRss([native.pid], stats);
  const prove: TileProver = async (input) => {
    const t0 = performance.now();
    const r = await native.prove(input);
    stats.tileMs.push(performance.now() - t0);
    return r;
  };
  return { prove, stats, close: () => (clearInterval(sampler), native.close()) };
}

async function snarkjsPool(o: PoolOptions): Promise<Pool> {
  if (o.mode === 'legacy' && o.inFlight !== 1) throw new Error('legacy mode proves one tile at a time per process');
  const args = [o.wasm, o.zkey, o.mode, ...(o.threads ? [String(o.threads)] : [])];
  const children: ChildProcess[] = Array.from({ length: o.processes }, () => fork(join(PROTO_ROOT, 'scripts/hd-prove-worker.ts'), args));
  await Promise.all(children.map((c) => new Promise((r) => c.once('message', r))));
  const stats: PoolStats = { tileMs: [], poolPeakRssMiB: 0 };
  const sampler = sampleRss(children.map((c) => c.pid!), stats);

  const pending = new Map<number, { resolve(r: Proved): void; reject(e: Error): void }>();
  const load = new Map<ChildProcess, number>(children.map((c) => [c, 0]));
  const freed: (() => void)[] = [];
  for (const c of children) {
    c.on('message', (m: Proved) => {
      load.set(c, load.get(c)! - 1);
      pending.get(m.index)?.resolve(m);
      pending.delete(m.index);
      freed.shift()?.();
    });
    c.on('exit', (code) => {
      for (const p of pending.values()) p.reject(new Error(`prover exited (${code})`));
      pending.clear();
    });
  }
  const leastLoaded = () => children.reduce((a, b) => (load.get(b)! < load.get(a)! ? b : a));
  const prove: TileProver = async (input, index) => {
    while (load.get(leastLoaded())! >= o.inFlight) await new Promise<void>((r) => freed.push(r));
    const child = leastLoaded();
    load.set(child, load.get(child)! + 1);
    const r = await new Promise<Proved>((resolve, reject) => {
      pending.set(index, { resolve, reject });
      child.send({ index, input });
    });
    stats.tileMs.push(r.ms);
    return r;
  };
  return { prove, stats, close: () => (clearInterval(sampler), children.forEach((c) => c.disconnect())) };
}

export const startPool = (o: PoolOptions): Promise<Pool> => (o.mode === 'native' ? nativePool(o) : snarkjsPool(o));

/** Concurrent tiles to hand the pool so that it never idles. */
export const poolConcurrency = (o: PoolOptions) => (o.mode === 'native' ? o.inFlight : o.processes * o.inFlight);

/** Pool settings from the environment; defaults to the fastest configuration measured (RAPPORT-HD.md §4). */
export function poolFromEnv(wasm: string, zkey: string, env = process.env): PoolOptions {
  const mode = env.HD_PROVER === 'legacy' || env.HD_PROVER === 'cached' ? env.HD_PROVER : 'native';
  return {
    wasm,
    zkey,
    mode,
    processes: Number(env.HD_CONCURRENCY ?? (mode === 'legacy' ? 3 : 1)),
    inFlight: Number(env.HD_IN_FLIGHT ?? (mode === 'native' ? 4 : mode === 'legacy' ? 1 : 2)),
    witnessWorkers: Number(env.HD_WITNESS_WORKERS ?? 1),
    ...(env.HD_THREADS ? { threads: Number(env.HD_THREADS) } : {}),
  };
}
