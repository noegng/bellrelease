// Read-only access to Stellar testnet: Horizon REST + Soroban RPC `simulateTransaction`
// and `getLedgerEntries`. Nothing here signs or submits a transaction.
import {
  Account,
  BASE_FEE,
  Contract,
  TransactionBuilder,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk/base';
import { Server } from '@stellar/stellar-sdk/rpc';
import deploymentJson from '../../deployments/testnet.json';
import proofJson from '../../deployments/testnet-proof.json';
import {
  CONTRACT_ERROR_NAMES,
  ML_DSA_65_SIGNATURE_BYTES,
  bytesToHex,
  extractContractErrorCode,
  hexToBytes,
  type TestnetDeployment,
  type TestnetProof,
} from '../../scripts/lib/pq-core';

export const deployment = deploymentJson as TestnetDeployment;
export const proof = proofJson as TestnetProof;

const REQUEST_TIMEOUT_MS = 15_000;
export const STROOPS_PER_XLM = 10_000_000n;

/** Raised when Horizon or the RPC cannot be reached or answers with a transport error. */
export class NetworkError extends Error {}

export async function fetchJson(url: string, init?: RequestInit): Promise<unknown> {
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

// ---------- Horizon ----------

export interface HorizonTx {
  hash: string;
  successful: boolean;
  source_account: string;
  ledger: number;
  created_at: string;
}

export function horizonTransaction(hash: string): Promise<HorizonTx> {
  return fetchJson(`${deployment.horizonUrl}/transactions/${hash}`) as Promise<HorizonTx>;
}

interface HorizonEffect {
  type: string;
  account?: string;
  contract?: string;
  asset_type?: string;
  amount?: string;
}

/** Native XLM moved by a transaction, read from its Horizon effects. */
export interface ReleaseTransfer {
  payerDebited: bigint;
  sellerCredited: bigint;
}

export async function releaseTransfer(
  hash: string,
  seller: string = deployment.sellerPublicKey,
  buyer?: string,
): Promise<ReleaseTransfer> {
  const body = (await fetchJson(
    `${deployment.horizonUrl}/transactions/${hash}/effects?limit=50`,
  )) as { _embedded?: { records?: HorizonEffect[] } };
  const effects = (body._embedded?.records ?? []).filter((e) => e.asset_type === 'native');
  const sum = (match: (e: HorizonEffect) => boolean): bigint =>
    effects.filter(match).reduce((total, e) => total + xlmToStroops(e.amount ?? '0'), 0n);
  return {
    payerDebited: sum(
      (e) => buyer
        ? e.type === 'account_debited' && e.account === buyer
        : e.type === 'contract_debited' && e.contract === deployment.bellreleaseContractId,
    ),
    sellerCredited: sum(
      (e) => e.type === 'account_credited' && e.account === seller,
    ),
  };
}

// ---------- Soroban RPC simulation ----------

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

/** `Error(Crypto, InvalidInput)`, `Error(Contract, #6) InvalidState`, or the first error line. */
export function describeError(errorText: string): string {
  const code = extractContractErrorCode(errorText);
  if (code !== null) {
    return `Error(Contract, #${code}) ${CONTRACT_ERROR_NAMES[code] ?? 'Unknown'}`;
  }
  const host = /Error\(\s*\w+\s*,\s*[\w#]+\s*\)/.exec(errorText);
  return host?.[0] ?? errorText.split('\n')[0] ?? errorText;
}

export const bytesScVal = (bytes: Uint8Array): xdr.ScVal => xdr.ScVal.scvBytes(bytes);
const dealIdScVal = (): xdr.ScVal => bytesScVal(hexToBytes(deployment.dealIdHex));

export interface LiveDeal {
  status: number;
  amountStroops: bigint;
  deliveredHashHex: string | null;
  latestLedger: number;
}

export async function readDeal(dealIdHex: string = deployment.dealIdHex): Promise<LiveDeal> {
  const sim = await simulate(
    deployment.bellreleaseContractId,
    'get_deal',
    bytesScVal(hexToBytes(dealIdHex)),
  );
  if (!sim.ok) {
    throw new Error(`get_deal failed: ${describeError(sim.error)}`);
  }
  const raw = scValToNative(sim.retval) as {
    status: number | bigint;
    amount: bigint | number | string;
    delivered_hash?: Uint8Array | null;
  };
  return {
    status: Number(raw.status),
    amountStroops: BigInt(raw.amount),
    deliveredHashHex: raw.delivered_hash ? bytesToHex(new Uint8Array(raw.delivered_hash)) : null,
    latestLedger: sim.latestLedger,
  };
}

/** Simulates `claim(disputedDealId)` on a buyer-contested deal. Never submitted. */
export function simulateDisputedClaim(disputedDealIdHex: string): Promise<Simulation> {
  return simulate(
    deployment.bellreleaseContractId,
    'claim',
    bytesScVal(hexToBytes(disputedDealIdHex)),
  );
}

/** Simulates `verify_delivery(deal_id, file_hash)`: runs CAP-87 `ml_dsa_65_verify` on-chain. */
export function simulateVerifyDelivery(fileHash: Uint8Array, dealIdHex: string = deployment.dealIdHex): Promise<Simulation> {
  return simulate(
    deployment.bellreleaseContractId,
    'verify_delivery',
    bytesScVal(hexToBytes(dealIdHex)),
    bytesScVal(fileHash),
  );
}

/**
 * Simulates a real `deliver(file_hash)` on the deal left Funded at setup, with Amara's public seal of
 * the original. Any other file fails inside CAP-87. Never submitted.
 */
export function simulatePendingDeliver(fileHash: Uint8Array): Promise<Simulation> {
  return simulate(
    deployment.bellreleaseContractId,
    'deliver',
    bytesScVal(hexToBytes(proof.pendingDealIdHex)),
    bytesScVal(fileHash),
    bytesScVal(hexToBytes(proof.pendingDeliverSigHex)),
  );
}

/** Simulates a second `release` on the already released deal. Never submitted. */
export function simulateReplayRelease(fileHash: Uint8Array): Promise<Simulation> {
  return simulate(
    deployment.bellreleaseContractId,
    'release',
    dealIdScVal(),
    bytesScVal(fileHash),
    bytesScVal(new Uint8Array(ML_DSA_65_SIGNATURE_BYTES)),
  );
}

export const rpcServer = new Server(deployment.rpcUrl);

/** What a contract instance runs: a Wasm blob (by SHA-256) or something else (built-in asset contract). */
export type Executable = { kind: 'wasm'; hashHex: string } | { kind: 'asset' } | { kind: 'other'; type: string };

/** Reads the contract instance ledger entry (`getLedgerEntries`) and returns its executable. */
export async function readExecutable(contractId: string): Promise<Executable> {
  let instance: Awaited<ReturnType<Server['getContractInstance']>>;
  try {
    instance = await rpcServer.getContractInstance(contractId);
  } catch (err) {
    const message = err instanceof Error ? err.message : (err as { message?: string }).message;
    throw new Error(`No contract instance for ${contractId} on testnet (${message ?? 'unknown error'})`);
  }
  const { executable } = instance;
  if (executable.type === 'contractExecutableWasm') {
    return { kind: 'wasm', hashHex: bytesToHex(new Uint8Array(executable.value.value)) };
  }
  if (executable.type === 'contractExecutableStellarAsset') {
    return { kind: 'asset' };
  }
  return { kind: 'other', type: executable.type };
}

// ---------- formatting & links ----------

export function xlmToStroops(xlm: string): bigint {
  const [whole = '0', frac = ''] = xlm.split('.');
  return BigInt(whole) * STROOPS_PER_XLM + BigInt(frac.padEnd(7, '0').slice(0, 7));
}

export function formatXlm(stroops: bigint): string {
  const sign = stroops < 0n ? '-' : '';
  const abs = stroops < 0n ? -stroops : stroops;
  const fracDigits = (abs % STROOPS_PER_XLM).toString().padStart(7, '0');
  const frac = fracDigits.replace(/0+$/, '');
  return `${sign}${abs / STROOPS_PER_XLM}${frac ? `.${frac}` : ''}`;
}

const EXPERT = 'https://stellar.expert/explorer/testnet';
export const explorer = {
  account: (id: string) => `${EXPERT}/account/${id}`,
  contract: (id: string) => `${EXPERT}/contract/${id}`,
  tx: (hash: string) => `${EXPERT}/tx/${hash}`,
};
