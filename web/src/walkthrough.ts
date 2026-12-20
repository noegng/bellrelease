// Live walkthrough: real testnet transactions from the browser. Two throwaway Stellar accounts
// (funded by Friendbot) and two ML-DSA-65 keypairs exist only in this tab's memory.
import { Address, BASE_FEE, Contract, Keypair, StrKey, TransactionBuilder, nativeToScVal, xdr } from '@stellar/stellar-sdk/base';
import { Api, assembleTransaction } from '@stellar/stellar-sdk/rpc';
import {
  CTX_ACCEPT,
  CTX_DELIVER,
  CTX_REJECT,
  buildCanonicalMessage,
  buildPortableReceipt,
  generateMlDsa65Keypair,
  sha256Utf8,
  signMlDsa65,
  type MlDsa65Keypair,
  type PortableReceipt,
} from '../../scripts/lib/pq-core';
import { NetworkError, bytesScVal, deployment, rpcServer as server, simulate, type Simulation } from './stellar';

const FRIENDBOT_URL = 'https://friendbot.stellar.org';
const AMOUNT_STROOPS = 1_000_000_000n; // 100 XLM
const DELIVERY_DEADLINE_OFFSET = 600_000;
const REVIEW_WINDOW_LEDGERS = 17_280;
const FEE = String(Number(BASE_FEE) * 1000);

export class FriendbotError extends Error {}

export interface Session {
  agency: Keypair; // the agency: escrows the fee
  photographer: Keypair; // the photographer: delivers the file
  agencyPq: MlDsa65Keypair;
  photographerPq: MlDsa65Keypair;
}

export interface LiveDeal {
  dealId: Uint8Array;
  message: Uint8Array;
  /** The photographer's ML-DSA-65 delivery seal: always covers the original photo's hash. */
  deliveredSig: Uint8Array;
  createTx: string;
}

export interface TxResult {
  hash: string;
  ledger: number;
}

async function friendbot(publicKey: string): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`${FRIENDBOT_URL}?addr=${encodeURIComponent(publicKey)}`, {
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    throw new FriendbotError(`Friendbot unreachable (${err instanceof Error ? err.message : String(err)})`);
  }
  if (!response.ok) {
    throw new FriendbotError(
      response.status === 429 ? 'Friendbot is rate-limiting this browser' : `Friendbot answered HTTP ${response.status}`,
    );
  }
}

export async function startSession(): Promise<Session> {
  const session: Session = {
    agency: Keypair.random(),
    photographer: Keypair.random(),
    agencyPq: generateMlDsa65Keypair(),
    photographerPq: generateMlDsa65Keypair(),
  };
  await Promise.all([friendbot(session.agency.publicKey()), friendbot(session.photographer.publicKey())]);
  return session;
}

async function submit(signer: Keypair, method: string, ...args: xdr.ScVal[]): Promise<TxResult> {
  const source = await server.getAccount(signer.publicKey());
  const tx = new TransactionBuilder(source, { fee: FEE, networkPassphrase: deployment.networkPassphrase })
    .addOperation(new Contract(deployment.bellreleaseContractId).call(method, ...args))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (Api.isSimulationError(sim)) {
    throw new Error(`${method} rejected in simulation: ${sim.error.split('\n')[0]}`);
  }
  const prepared = assembleTransaction(tx, sim).build();
  prepared.sign(signer);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === 'ERROR') {
    throw new Error(`${method}: sendTransaction ERROR`);
  }
  for (let attempt = 0; attempt < 40; attempt++) {
    const res = await server.getTransaction(sent.hash);
    if (res.status === Api.GetTransactionStatus.SUCCESS) {
      return { hash: sent.hash, ledger: res.ledger };
    }
    if (res.status === Api.GetTransactionStatus.FAILED) {
      throw new Error(`${method} failed on-chain (${sent.hash})`);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new NetworkError(`${method}: no confirmation after 40 s (${sent.hash})`);
}

/** create_deal: the agency escrows 100 XLM before the photographer signs the file digest. */
export async function fundDeal(session: Session, fileHash: Uint8Array): Promise<LiveDeal> {
  const dealId = crypto.getRandomValues(new Uint8Array(32));
  const { sequence } = await server.getLatestLedger();
  const tx = await submit(
    session.agency,
    'create_deal',
    bytesScVal(dealId),
    new Address(session.agency.publicKey()).toScVal(),
    new Address(session.photographer.publicKey()).toScVal(),
    new Address(deployment.tokenContractId).toScVal(),
    nativeToScVal(AMOUNT_STROOPS, { type: 'i128' }),
    bytesScVal(session.photographerPq.publicKey),
    bytesScVal(session.agencyPq.publicKey),
    nativeToScVal(sequence + DELIVERY_DEADLINE_OFFSET, { type: 'u32' }),
    nativeToScVal(REVIEW_WINDOW_LEDGERS, { type: 'u32' }),
  );
  const message = buildCanonicalMessage(
    await sha256Utf8(deployment.networkPassphrase),
    StrKey.decodeContract(deployment.bellreleaseContractId),
    dealId,
    fileHash,
  );
  const deliveredSig = signMlDsa65(message, session.photographerPq.secretKey, CTX_DELIVER);
  return { dealId, message, deliveredSig, createTx: tx.hash };
}

/** Delivers the retouched photo's hash, which the signature does not cover: simulation only. */
export function simulateTamperedDeliver(deal: LiveDeal, tamperedHash: Uint8Array): Promise<Simulation> {
  return simulate(
    deployment.bellreleaseContractId,
    'deliver',
    bytesScVal(deal.dealId),
    bytesScVal(tamperedHash),
    bytesScVal(deal.deliveredSig),
  );
}

export function deliver(session: Session, deal: LiveDeal, fileHash: Uint8Array): Promise<TxResult> {
  return submit(session.photographer, 'deliver', bytesScVal(deal.dealId), bytesScVal(fileHash), bytesScVal(deal.deliveredSig));
}

/**
 * release: the photographer submits the agency's ML-DSA-65 acceptance. The agency's Ed25519 key signs
 * nothing; the contract calls no require_auth on this path.
 */
export async function release(
  session: Session,
  deal: LiveDeal,
  fileHash: Uint8Array,
): Promise<{ tx: TxResult; receipt: PortableReceipt }> {
  const acceptSig = signMlDsa65(deal.message, session.agencyPq.secretKey, CTX_ACCEPT);
  const tx = await submit(session.photographer, 'release', bytesScVal(deal.dealId), bytesScVal(fileHash), bytesScVal(acceptSig));
  const receipt = buildPortableReceipt({
    networkPassphrase: deployment.networkPassphrase,
    contractId: deployment.bellreleaseContractId,
    canonicalMessage: deal.message,
    sellerPqPublicKey: session.photographerPq.publicKey,
    deliveredSig: deal.deliveredSig,
    buyerPqPublicKey: session.agencyPq.publicKey,
    acceptSig,
    releaseTxHash: tx.hash,
  });
  return { tx, receipt };
}

/** contest: the agency's ML-DSA-65 rejection freezes the escrow in Disputed. */
export function contest(session: Session, deal: LiveDeal, fileHash: Uint8Array): Promise<TxResult> {
  const rejectSig = signMlDsa65(deal.message, session.agencyPq.secretKey, CTX_REJECT);
  return submit(session.agency, 'contest', bytesScVal(deal.dealId), bytesScVal(fileHash), bytesScVal(rejectSig));
}
