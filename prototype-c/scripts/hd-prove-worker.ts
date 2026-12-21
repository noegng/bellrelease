// Child process of `pnpm hd:run` / `hd:bench`: proves tiles sent over IPC. Witnesses (secrets included)
// arrive over IPC and are never written to disk.
//   argv: wasm zkey [mode=cached|legacy] [threads]
// cached: the zkey and the witness program are read once and kept in memory (public parameters only), and
//         several proofs may be in flight so one's single-threaded steps overlap another's multi-exponentiations.
// legacy: `groth16.fullProve` from files on every tile, as measured on 21 Dec. (reference 1 713.78 s).
import { readFileSync } from 'node:fs';
import { groth16, wtns } from 'snarkjs';

const [wasm, zkey, mode = 'cached', threads] = process.argv.slice(2) as [string, string, string?, string?];
// ffjavascript sizes its thread pool from navigator.hardwareConcurrency: bound it per process.
if (threads) Object.defineProperty(globalThis.navigator, 'hardwareConcurrency', { value: Number(threads) });

type Job = { index: number; input: Record<string, unknown> };
type Prover = (input: Record<string, unknown>) => Promise<{ proof: unknown; publicSignals: string[] }>;

function cachedProver(): Prover {
  const zkeyMem = { type: 'mem' as const, data: readFileSync(zkey) };
  const wasmMem = { type: 'mem' as const, data: readFileSync(wasm) };
  return async (input) => {
    const witness: { type: 'mem'; data?: Uint8Array } = { type: 'mem' };
    await wtns.calculate(input, wasmMem, witness);
    return groth16.prove(zkeyMem, witness as { type: 'mem'; data: Uint8Array });
  };
}

const prove: Prover = mode === 'legacy' ? (input) => groth16.fullProve(input, wasm, zkey) : cachedProver();

process.on('message', async (m: Job) => {
  const t0 = performance.now();
  const { proof, publicSignals } = await prove(m.input);
  process.send!({ index: m.index, proof, publicSignals, ms: performance.now() - t0 });
});
process.on('disconnect', () => process.exit(0));
process.send!({ ready: true });
