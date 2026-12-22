// Read-only access to Stellar testnet through Horizon. Nothing here signs or submits a transaction.
import type { HorizonOperation } from '../../prototype-c/src/hd/receipt';
import { liveVerdict, type RecordedStep } from './hd-replay';

const HORIZON_URL = 'https://horizon-testnet.stellar.org';
const REQUEST_TIMEOUT_MS = 15_000;

/** Raised when Horizon cannot be reached or answers with a transport error. */
export class NetworkError extends Error {}

interface HorizonTx {
  successful: boolean;
  ledger: number;
}

async function read(path: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`${HORIZON_URL}${path}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (err) {
    throw new NetworkError(`Horizon unreachable (${err instanceof Error ? err.message : String(err)})`);
  }
  if (!response.ok) throw new NetworkError(`Horizon answered HTTP ${response.status}`);
  return response.json();
}

/** Reads a recorded transaction again: its status and ledger, and the call and payment it carried. */
export async function readLive(step: RecordedStep): Promise<'match' | 'mismatch'> {
  const [tx, page] = await Promise.all([read(`/transactions/${step.hash}`), read(`/transactions/${step.hash}/operations`)]);
  return liveVerdict(step, tx as HorizonTx, (page as { _embedded: { records: HorizonOperation[] } })._embedded.records);
}
