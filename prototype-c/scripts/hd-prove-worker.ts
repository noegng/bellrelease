// Child process of `pnpm hd:run`: proves one tile per IPC message. The witness (secrets included)
// arrives over IPC and is never written to disk.
import { groth16 } from 'snarkjs';

const [wasm, zkey] = process.argv.slice(2) as [string, string];
process.on('message', async (m: { index: number; input: Record<string, unknown> }) => {
  const t0 = performance.now();
  const { proof, publicSignals } = await groth16.fullProve(m.input, wasm, zkey);
  process.send!({ index: m.index, proof, publicSignals, ms: performance.now() - t0, maxRssMiB: Math.round(process.resourceUsage().maxRSS / 1024) });
});
process.on('disconnect', () => process.exit(0));
