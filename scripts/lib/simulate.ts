// Read-only Soroban RPC `simulateTransaction`. Nothing here signs or submits a transaction.
import { Account, BASE_FEE, Contract, TransactionBuilder, xdr } from '@stellar/stellar-sdk/base';
import deployment from '../../deployments/testnet.json';

const REQUEST_TIMEOUT_MS = 15_000;

/** Raised when the RPC cannot be reached or answers with a transport error. */
class NetworkError extends Error {}

async function fetchJson(url: string, init?: RequestInit): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new NetworkError(`${new URL(url).host} unreachable (${reason})`);
  }
  if (!response.ok) {
    throw new NetworkError(`${new URL(url).host} answered HTTP ${response.status}`);
  }
  return response.json();
}

interface RawSimulation {
  latestLedger: number;
  error?: string;
  results?: { xdr: string }[];
}

export type Simulation =
  | { ok: true; latestLedger: number; latencyMs: number; retval: xdr.ScVal }
  | { ok: false; latestLedger: number; latencyMs: number; error: string };

async function rpcCall<T>(method: string, params: unknown): Promise<T> {
  const body = (await fetchJson(deployment.rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })) as { result?: T; error?: { message?: string } };
  if (!body.result) {
    throw new NetworkError(`RPC error: ${body.error?.message ?? 'empty response'}`);
  }
  return body.result;
}

export async function simulate(contractId: string, method: string, ...args: xdr.ScVal[]): Promise<Simulation> {
  // Sequence "0" is fine: simulation never checks or consumes the source sequence number.
  const tx = new TransactionBuilder(new Account(deployment.buyerPublicKey, '0'), {
    fee: BASE_FEE,
    networkPassphrase: deployment.networkPassphrase,
  })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(30)
    .build();

  const started = performance.now();
  const result = await rpcCall<RawSimulation>('simulateTransaction', { transaction: tx.toXDR() });
  const latencyMs = Math.round(performance.now() - started);

  const { latestLedger, error, results } = result;
  if (error) {
    return { ok: false, latestLedger, latencyMs, error };
  }
  const first = results?.[0];
  if (!first) {
    throw new NetworkError('RPC simulation returned no result');
  }
  return { ok: true, latestLedger, latencyMs, retval: xdr.ScVal.fromXDR(first.xdr, 'base64') };
}
