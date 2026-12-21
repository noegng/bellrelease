// Minimal typings for the untyped published libraries used by prototype C.
declare module 'circomlibjs' {
  export interface F1Field {
    toObject(x: unknown): bigint;
    e(x: bigint | number | string): unknown;
  }
  export interface PoseidonFn {
    (inputs: readonly bigint[], initState?: bigint, nOut?: number): any;
    F: F1Field;
  }
  export type Point = [unknown, unknown];
  export interface BabyJub {
    F: F1Field;
    Base8: Point;
    subOrder: bigint;
    mulPointEscalar(p: Point, e: bigint): Point;
    inCurve(p: Point): boolean;
  }
  export function buildPoseidon(): Promise<PoseidonFn>;
  export function buildBabyjub(): Promise<BabyJub>;
}

declare module 'snarkjs' {
  export const groth16: {
    fullProve(input: Record<string, unknown>, wasm: string, zkey: string): Promise<{ proof: Groth16ProofJson; publicSignals: string[] }>;
    prove(zkey: string | MemFile, witness: string | MemFile, logger?: unknown): Promise<{ proof: Groth16ProofJson; publicSignals: string[] }>;
    verify(vkey: unknown, publicSignals: readonly string[], proof: Groth16ProofJson): Promise<boolean>;
  };
  /** fastfile in-memory file: snarkjs reads (and writes) `data` instead of a path. */
  export interface MemFile {
    type: 'mem';
    data: Uint8Array;
  }
  export const wtns: {
    calculate(input: Record<string, unknown>, wasm: string | MemFile, out: { type: 'mem'; data?: Uint8Array } | string): Promise<void>;
  };
  export const zKey: {
    newZKey(r1cs: string, ptau: string, out: string): Promise<unknown>;
    contribute(input: string, out: string, name: string, entropy: string, logger?: unknown): Promise<Uint8Array>;
    exportVerificationKey(zkey: string): Promise<unknown>;
    verifyFromR1cs(r1cs: string, ptau: string, zkey: string): Promise<boolean>;
  };
  export const powersOfTau: {
    newAccumulator(curve: unknown, power: number, out: string): Promise<unknown>;
    contribute(input: string, out: string, name: string, entropy: string): Promise<unknown>;
    preparePhase2(input: string, out: string): Promise<unknown>;
  };
  export const curves: {
    getCurveFromName(name: string): Promise<{ terminate(): Promise<void> }>;
  };
  export interface Groth16ProofJson {
    pi_a: string[];
    pi_b: string[][];
    pi_c: string[];
    protocol: string;
    curve: string;
  }
}
