// Finish the shared setup before the test runner buffers output from parallel suites.
import { buildNativeProver } from '../src/hd/native.ts';
import { smallTileSetup } from './hd-setup.ts';

console.time('HD test setup');
try {
  console.log('HD tests: building the native prover with Cargo (offline)…');
  buildNativeProver();
  await smallTileSetup();
} finally {
  await (globalThis as { curve_bn128?: { terminate(): Promise<void> } }).curve_bn128?.terminate();
  console.timeEnd('HD test setup');
}
