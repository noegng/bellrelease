// Compiles ZkcpPhoto(128, 72) into build/zkcp_photo (r1cs + wasm witness generator).
import { compileCircuit } from '../src/circuit.ts';

const t0 = performance.now();
const out = compileCircuit({ name: 'zkcp_photo', width: 128, height: 72, r1cs: true });
console.log(JSON.stringify({ ...out, seconds: +((performance.now() - t0) / 1000).toFixed(1) }));
