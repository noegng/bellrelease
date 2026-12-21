// Stellar testnet access for prototype C: reads (getLedgerEntries, raw getTransaction / getEvents) and a
// recorder that keeps every transaction sent to the RPC, simulations included, so the run can prove which
// requests did or did not carry a secret.
import {
  Asset,
  Contract,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
  type Keypair,
  type Transaction,
} from '@stellar/stellar-sdk';
import { accountKey, bytes32, codeKey, contractDataKey, dealKey, instanceKey, parseDeal, sacBalanceKey, type ChainDeal } from './chain.ts';

export const RPC_URL = process.env.STELLAR_RPC_URL ?? 'https://soroban-testnet.stellar.org';
export const HORIZON_URL = 'https://horizon-testnet.stellar.org';
export const PASSPHRASE = Networks.TESTNET;
export const NATIVE_SAC = Asset.native().contractId(PASSPHRASE);
export const explorerTx = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
export const explorerContract = (id: string) => `https://stellar.expert/explorer/testnet/contract/${id}`;

/** Plain JSON view of SDK objects (bigint → string, bytes → hex). */
export const plain = (x: unknown): any =>
  JSON.parse(JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? v.toString() : v instanceof Uint8Array ? Buffer.from(v).toString('hex') : v)));

export const contractErrorCode = (message: string): number | undefined => {
  const m = /Error\(Contract, #(\d+)\)/.exec(message);
  return m ? Number(m[1]) : undefined;
};

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function rawRpc(method: string, params?: unknown): Promise<any> {
  const res = await fetch(RPC_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const body = (await res.json()) as { result?: unknown; error?: { message: string } };
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result;
}

export type Missing = { state: 'Missing' };

export async function readDeal(server: rpc.Server, contract: string, dealId: bigint): Promise<(ChainDeal & { ledger: number }) | (Missing & { ledger: number })> {
  const res = await server.getLedgerEntries(contractDataKey(contract, dealKey(dealId)));
  const e = res.entries[0];
  if (!e) return { state: 'Missing', ledger: res.latestLedger };
  return { ...parseDeal((e.val as any).contractData.val as xdr.ScVal), ledger: res.latestLedger };
}

export async function xlmBalance(server: rpc.Server, g: string): Promise<bigint> {
  const res = await server.getLedgerEntries(accountKey(g));
  const e = res.entries[0];
  if (!e) throw new Error(`account ${g} not found`);
  return BigInt(plain(e.val).account.balance);
}

/** SAC balance of a contract holder, 0 when the entry does not exist. */
export async function sacBalance(server: rpc.Server, token: string, holder: string): Promise<bigint> {
  const res = await server.getLedgerEntries(sacBalanceKey(token, holder));
  const e = res.entries[0];
  if (!e) return 0n;
  const v = scValToNative((e.val as any).contractData.val as xdr.ScVal) as { amount: bigint };
  return v.amount;
}

/** Wasm hash of a deployed contract, and whether its code entry is live. */
export async function contractCode(server: rpc.Server, contract: string): Promise<{ wasmHash: string; codeLive: boolean }> {
  const res = await server.getLedgerEntries(instanceKey(contract));
  const e = res.entries[0];
  if (!e) throw new Error(`contract ${contract} not found`);
  const wasmHash = plain(e.val).contract_data.val.contract_instance.executable.wasm as string;
  const code = await server.getLedgerEntries(codeKey(Buffer.from(wasmHash, 'hex')));
  return { wasmHash, codeLive: code.entries.length === 1 };
}

export interface Outgoing {
  kind: 'simulate' | 'send';
  label: string;
  xdr: string;
  at: string;
}

export interface TxRecord {
  label: string;
  hash: string;
  /** REJECTED: refused by the RPC/core before inclusion; PENDING: not seen in a ledger before the poll ended. */
  status: 'SUCCESS' | 'FAILED' | 'REJECTED' | 'PENDING';
  source: string;
  ledger?: number;
  feeChargedStroops?: string;
  returnValue?: unknown;
  error?: unknown;
  explorer: string;
}

export interface SimRecord {
  label: string;
  ok: boolean;
  contractError?: number;
  error?: string;
  instructions?: number;
  diskReadBytes?: number;
  writeBytes?: number;
  minResourceFee?: string;
  footprint?: { readOnly: string[]; readWrite: string[] };
  latestLedger: number;
}

export const toArgs = {
  u64: (v: bigint) => nativeToScVal(v, { type: 'u64' }),
  u32: (v: number) => nativeToScVal(v, { type: 'u32' }),
  i128: (v: bigint) => nativeToScVal(v, { type: 'i128' }),
  address: (v: string) => nativeToScVal(v, { type: 'address' }),
  fr: (v: bigint | string) => xdr.ScVal.scvBytes(bytes32(BigInt(v))),
  hex: (h: string) => xdr.ScVal.scvBytes(Buffer.from(h, 'hex')),
};

/** Wraps the RPC server and keeps a copy of every transaction it receives. */
export class RecordingRpc {
  readonly server = new rpc.Server(RPC_URL);
  readonly outgoing: Outgoing[] = [];
  readonly included: TxRecord[] = [];

  private note(kind: Outgoing['kind'], label: string, tx: Transaction) {
    this.outgoing.push({ kind, label, xdr: tx.toXDR(), at: new Date().toISOString() });
  }

  async latestLedger(): Promise<number> {
    return (await this.server.getLatestLedger()).sequence;
  }

  async waitForLedger(target: number, log: (s: string) => void): Promise<number> {
    for (;;) {
      const now = await this.latestLedger();
      if (now >= target) return now;
      log(`  ledger ${now} → waiting for ${target} (${target - now} left)`);
      await sleep(Math.min(30_000, Math.max(5_000, (target - now) * 2_500)));
    }
  }

  async build(source: string, op: xdr.Operation, fee = 10_000): Promise<Transaction> {
    const account = await this.server.getAccount(source);
    return new TransactionBuilder(account, { fee: String(fee), networkPassphrase: PASSPHRASE }).addOperation(op).setTimeout(300).build();
  }

  call = (contract: string, fn: string, ...args: xdr.ScVal[]) => new Contract(contract).call(fn, ...args);

  async simulate(tx: Transaction, label: string, authMode?: 'enforce' | 'record' | 'record_allow_nonroot'): Promise<{ rec: SimRecord; sim: rpc.Api.SimulateTransactionResponse }> {
    this.note('simulate', label, tx);
    const sim = await this.server.simulateTransaction(tx, undefined, authMode as never);
    if (rpc.Api.isSimulationError(sim)) {
      const code = contractErrorCode(sim.error);
      return { rec: { label, ok: false, ...(code === undefined ? {} : { contractError: code }), error: sim.error.split('\n')[0]!.slice(0, 300), latestLedger: sim.latestLedger }, sim };
    }
    const data = (sim as rpc.Api.SimulateTransactionSuccessResponse).transactionData.build();
    const r = plain(data).resources;
    const fp = (data as any).resources.footprint;
    return {
      rec: {
        label,
        ok: true,
        instructions: Number(r.instructions),
        diskReadBytes: Number(r.disk_read_bytes),
        writeBytes: Number(r.write_bytes),
        minResourceFee: String((sim as rpc.Api.SimulateTransactionSuccessResponse).minResourceFee),
        footprint: {
          readOnly: (fp.readOnly as xdr.LedgerKey[]).map((k) => k.toXDR('base64')).sort(),
          readWrite: (fp.readWrite as xdr.LedgerKey[]).map((k) => k.toXDR('base64')).sort(),
        },
        latestLedger: sim.latestLedger,
      },
      sim,
    };
  }

  /** Simulate a call that carries no secret and that is expected to be refused. */
  async refusal(source: string, contract: string, fn: string, args: xdr.ScVal[], label: string, authMode?: 'enforce'): Promise<SimRecord> {
    return (await this.simulate(await this.build(source, this.call(contract, fn, ...args)), label, authMode)).rec;
  }

  async send(tx: Transaction, label: string, source: string, pollSeconds = 90): Promise<TxRecord> {
    this.note('send', label, tx);
    const sent = await this.server.sendTransaction(tx);
    const base = { label, hash: sent.hash, source, explorer: explorerTx(sent.hash) };
    if (sent.status === 'ERROR' || sent.status === 'TRY_AGAIN_LATER') {
      const rec: TxRecord = { ...base, status: 'REJECTED', error: { sendStatus: sent.status, errorResult: plain(sent.errorResult ?? null) } };
      this.included.push(rec);
      return rec;
    }
    for (let i = 0; i < pollSeconds; i++) {
      const r = await this.server.getTransaction(sent.hash);
      if (r.status === rpc.Api.GetTransactionStatus.SUCCESS || r.status === rpc.Api.GetTransactionStatus.FAILED) {
        const result = plain(r.resultXdr);
        const rec: TxRecord = {
          ...base,
          status: r.status === rpc.Api.GetTransactionStatus.SUCCESS ? 'SUCCESS' : 'FAILED',
          ledger: r.ledger,
          feeChargedStroops: String(result.fee_charged),
          ...(r.status === rpc.Api.GetTransactionStatus.SUCCESS && r.returnValue ? { returnValue: plain(scValToNative(r.returnValue)) } : {}),
          ...(r.status === rpc.Api.GetTransactionStatus.FAILED ? { error: result.result } : {}),
        };
        this.included.push(rec);
        return rec;
      }
      await sleep(1000);
    }
    const rec: TxRecord = { ...base, status: 'PENDING' };
    this.included.push(rec);
    return rec;
  }

  /** Simulate (no secret in the arguments), assemble, sign and send. */
  async invoke(signer: Keypair, op: xdr.Operation, label: string): Promise<{ tx: TxRecord; sim: SimRecord }> {
    const tx = await this.build(signer.publicKey(), op);
    const { rec, sim } = await this.simulate(tx, label);
    if (!rec.ok) throw new Error(`${label}: simulation refused: ${rec.error}`);
    const prepared = rpc.assembleTransaction(tx, sim).build();
    prepared.sign(signer);
    return { tx: await this.send(prepared, label, signer.publicKey()), sim: rec };
  }

  /** True if any recorded outgoing transaction (simulation or submission) contains these bytes. */
  sentBytes(needle: Buffer, until?: number): Outgoing[] {
    return this.outgoing.slice(0, until).filter((o) => Buffer.from(o.xdr, 'base64').includes(needle));
  }
}

/** Raw XDR of an included transaction (envelope, result, metadata, events) as stored by the RPC. */
export async function rawTransaction(hash: string): Promise<{ status: string; ledger?: number; blobs: string[] }> {
  const r = await rawRpc('getTransaction', { hash });
  const blobs = [r.envelopeXdr, r.resultXdr, r.resultMetaXdr, ...(r.events?.contractEventsXdr?.flat() ?? []), ...(r.events?.transactionEventsXdr ?? [])].filter(
    (b): b is string => typeof b === 'string',
  );
  return { status: r.status, ledger: r.ledger, blobs };
}

/** Every contract event the RPC still holds for this contract since `startLedger`. */
export async function contractEvents(contract: string, startLedger: number): Promise<{ topics: string[]; value: string; ledger: number; txHash: string }[]> {
  const out: { topics: string[]; value: string; ledger: number; txHash: string }[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const params = cursor
      ? { filters: [{ type: 'contract', contractIds: [contract] }], pagination: { cursor, limit: 100 } }
      : { startLedger, filters: [{ type: 'contract', contractIds: [contract] }], pagination: { limit: 100 } };
    const r = await rawRpc('getEvents', params);
    for (const e of r.events as any[]) out.push({ topics: e.topic, value: e.value, ledger: e.ledger, txHash: e.txHash });
    if ((r.events as unknown[]).length < 100) break;
    cursor = r.cursor;
  }
  return out;
}
