// Read-only access to Stellar testnet through Horizon. Nothing here signs or submits a transaction.
const HORIZON_URL = 'https://horizon-testnet.stellar.org';
const REQUEST_TIMEOUT_MS = 15_000;

/** Raised when Horizon cannot be reached or answers with a transport error. */
export class NetworkError extends Error {}

export interface HorizonTx {
  successful: boolean;
  ledger: number;
}

export async function horizonTransaction(hash: string): Promise<HorizonTx> {
  let response: Response;
  try {
    response = await fetch(`${HORIZON_URL}/transactions/${hash}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (err) {
    throw new NetworkError(`Horizon unreachable (${err instanceof Error ? err.message : String(err)})`);
  }
  if (!response.ok) throw new NetworkError(`Horizon answered HTTP ${response.status}`);
  return response.json() as Promise<HorizonTx>;
}
