// Worker thread of `startNativeProver`: computes circom witnesses (.wtns bytes) with snarkjs, in memory.
import { readFileSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { wtns } from 'snarkjs';

const wasm = { type: 'mem' as const, data: readFileSync(workerData.wasm as string) };
parentPort!.on('message', async ({ id, input }: { id: number; input: Record<string, unknown> }) => {
  const out: { type: 'mem'; data?: Uint8Array } = { type: 'mem' };
  try {
    await wtns.calculate(input, wasm, out);
    parentPort!.postMessage({ id, wtns: out.data });
  } catch (e) {
    parentPort!.postMessage({ id, error: (e as Error).message });
  }
});
