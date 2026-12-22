import {
  Address,
  Contract,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import { bytesToHex, hexToBytes } from './crypto.js';
import type {
  ChainFinalityReader,
  DeliveryStatusCode,
  OnChainDealSnapshot,
  OnChainEntitlementSnapshot,
  TxFinalityResult,
} from './custodian.js';

export const DEFAULT_RPC_URL = process.env.STELLAR_RPC_URL ?? 'https://soroban-testnet.stellar.org';
export const DEFAULT_HORIZON_URL =
  process.env.STELLAR_HORIZON_URL ?? 'https://horizon-testnet.stellar.org';
export const DEFAULT_NETWORK_PASSPHRASE =
  process.env.STELLAR_NETWORK_PASSPHRASE ?? Networks.TESTNET;
export const BASE_FEE = '100000';

export const DELIVERY_ERROR_NAMES: Record<number, string> = {
  1: 'InvalidAmount',
  2: 'InvalidDeadline',
  3: 'InvalidParties',
  4: 'DealAlreadyExists',
  5: 'DealNotFound',
  6: 'InvalidState',
  7: 'DealExpired',
  8: 'UnauthorizedBuyer',
  9: 'UnauthorizedCustodian',
  10: 'InvalidZkProof',
  11: 'CiphertextMismatch',
  12: 'EnvelopeCommitmentMismatch',
  13: 'PngHashMismatch',
  14: 'InvalidHash',
  15: 'UnauthorizedCaller',
  16: 'NotEntitled',
};

export interface Groth16ProofHex {
  aHex: string;
  bHex: string;
  cHex: string;
}

export const scBytes = (bytes: Uint8Array): xdr.ScVal => xdr.ScVal.scvBytes(Buffer.from(bytes));
export const scBytesHex = (hex: string): xdr.ScVal => scBytes(hexToBytes(hex));

export function scGroth16Proof(proof: Groth16ProofHex): xdr.ScVal {
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('a'), val: scBytesHex(proof.aHex) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('b'), val: scBytesHex(proof.bHex) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('c'), val: scBytesHex(proof.cHex) }),
  ]);
}

export function extractContractErrorCode(errorText: string): number | null {
  const match = /Error\(\s*Contract\s*,\s*#(\d+)\s*\)/i.exec(errorText);
  if (!match?.[1]) return null;
  const code = Number.parseInt(match[1], 10);
  return Number.isNaN(code) ? null : code;
}

function asHexBytes(val: unknown, field: string): string {
  if (val instanceof Uint8Array) return bytesToHex(val);
  throw new Error(`Expected Uint8Array for ${field}, got ${typeof val}`);
}

function asOptionalHexBytes(val: unknown, field: string): string | null {
  if (val === null || val === undefined) return null;
  return asHexBytes(val, field);
}

function asOptionalNumber(val: unknown): number | null {
  if (val === null || val === undefined) return null;
  return Number(val);
}

export function parseDeliveryDeal(scVal: xdr.ScVal): OnChainDealSnapshot {
  const raw = scValToNative(scVal) as Record<string, unknown>;
  return {
    dealIdHex: asHexBytes(raw.deal_id, 'deal_id'),
    seller: String(raw.seller),
    buyer: String(raw.buyer),
    custodian: String(raw.custodian),
    token: String(raw.token),
    amountStroops: BigInt(raw.amount as bigint | number | string),
    zkVerifier: String(raw.zk_verifier),
    origCommitmentHex: asHexBytes(raw.orig_commitment, 'orig_commitment'),
    previewCommitmentHex: asHexBytes(raw.preview_commitment, 'preview_commitment'),
    pngSha256Hex: asHexBytes(raw.png_sha256, 'png_sha256'),
    ciphertextSha256Hex: asHexBytes(raw.ciphertext_sha256, 'ciphertext_sha256'),
    buyerKemPkSha256Hex: asHexBytes(raw.buyer_kem_pk_sha256, 'buyer_kem_pk_sha256'),
    zkVerified: Boolean(raw.zk_verified),
    expiryLedger: Number(raw.expiry_ledger),
    status: Number(raw.status) as DeliveryStatusCode,
    envelopeCommitmentHex: asOptionalHexBytes(raw.envelope_commitment, 'envelope_commitment'),
    attestedLedger: asOptionalNumber(raw.attested_ledger),
    paidLedger: asOptionalNumber(raw.paid_ledger),
    entitled: Boolean(raw.entitled),
  };
}

export function parseKeyEntitlement(scVal: xdr.ScVal): OnChainEntitlementSnapshot {
  const raw = scValToNative(scVal) as Record<string, unknown>;
  return {
    recipient: String(raw.recipient),
    buyerKemPkSha256Hex: asHexBytes(raw.buyer_kem_pk_sha256, 'buyer_kem_pk_sha256'),
    ciphertextSha256Hex: asHexBytes(raw.ciphertext_sha256, 'ciphertext_sha256'),
    envelopeCommitmentHex: asHexBytes(raw.envelope_commitment, 'envelope_commitment'),
    grantedLedger: Number(raw.granted_ledger),
  };
}

export function buildCreateDealOp(
  contractId: string,
  params: {
    dealIdHex: string;
    seller: string;
    buyer: string;
    custodian: string;
    token: string;
    amountStroops: bigint;
    zkVerifier: string;
    zkProof: Groth16ProofHex;
    origCommitmentHex: string;
    previewCommitmentHex: string;
    pngSha256Hex: string;
    ciphertextSha256Hex: string;
    buyerKemPkSha256Hex: string;
    expiryLedger: number;
  },
): xdr.Operation {
  return new Contract(contractId).call(
    'create_deal',
    scBytesHex(params.dealIdHex),
    Address.fromString(params.seller).toScVal(),
    Address.fromString(params.buyer).toScVal(),
    Address.fromString(params.custodian).toScVal(),
    Address.fromString(params.token).toScVal(),
    nativeToScVal(params.amountStroops, { type: 'i128' }),
    Address.fromString(params.zkVerifier).toScVal(),
    scGroth16Proof(params.zkProof),
    scBytesHex(params.origCommitmentHex),
    scBytesHex(params.previewCommitmentHex),
    scBytesHex(params.pngSha256Hex),
    scBytesHex(params.ciphertextSha256Hex),
    scBytesHex(params.buyerKemPkSha256Hex),
    nativeToScVal(params.expiryLedger, { type: 'u32' }),
  );
}

export function buildAttestCustodyOp(
  contractId: string,
  params: {
    dealIdHex: string;
    custodian: string;
    expectedPngSha256Hex: string;
    expectedCiphertextSha256Hex: string;
    envelopeCommitmentHex: string;
  },
): xdr.Operation {
  return new Contract(contractId).call(
    'attest_custody',
    scBytesHex(params.dealIdHex),
    Address.fromString(params.custodian).toScVal(),
    scBytesHex(params.expectedPngSha256Hex),
    scBytesHex(params.expectedCiphertextSha256Hex),
    scBytesHex(params.envelopeCommitmentHex),
  );
}

export function buildPayAndGrantOp(
  contractId: string,
  params: {
    dealIdHex: string;
    payer: string;
    expectedCiphertextSha256Hex: string;
    expectedEnvelopeCommitmentHex: string;
  },
): xdr.Operation {
  return new Contract(contractId).call(
    'pay_and_grant_key_right',
    scBytesHex(params.dealIdHex),
    Address.fromString(params.payer).toScVal(),
    scBytesHex(params.expectedCiphertextSha256Hex),
    scBytesHex(params.expectedEnvelopeCommitmentHex),
  );
}

export function buildCancelDealOp(
  contractId: string,
  dealIdHex: string,
  caller: string,
): xdr.Operation {
  return new Contract(contractId).call(
    'cancel_deal',
    scBytesHex(dealIdHex),
    Address.fromString(caller).toScVal(),
  );
}

export async function simulateOperation(
  rpcServer: rpc.Server,
  sourcePublicKey: string,
  operation: xdr.Operation,
  networkPassphrase = DEFAULT_NETWORK_PASSPHRASE,
): Promise<rpc.Api.SimulateTransactionResponse> {
  const sourceAccount = await rpcServer.getAccount(sourcePublicKey);
  const tx = new TransactionBuilder(sourceAccount, { fee: BASE_FEE, networkPassphrase })
    .addOperation(operation)
    .setTimeout(60)
    .build();
  return rpcServer.simulateTransaction(tx);
}

/** Live Stellar Soroban RPC finality reader used by the independent KeyCustodian. */
export class SorobanRpcFinalityReader implements ChainFinalityReader {
  constructor(
    private readonly rpcServer: rpc.Server,
    private readonly readSourcePublicKey: string,
    private readonly networkPassphrase = DEFAULT_NETWORK_PASSPHRASE,
  ) {}

  async getDeal(contractId: string, dealIdHex: string): Promise<OnChainDealSnapshot | null> {
    const sim = await simulateOperation(
      this.rpcServer,
      this.readSourcePublicKey,
      new Contract(contractId).call('get_deal', scBytesHex(dealIdHex)),
      this.networkPassphrase,
    );
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result?.retval) {
      return null;
    }
    return parseDeliveryDeal(sim.result.retval);
  }

  async getEntitlement(
    contractId: string,
    dealIdHex: string,
  ): Promise<OnChainEntitlementSnapshot | null> {
    const sim = await simulateOperation(
      this.rpcServer,
      this.readSourcePublicKey,
      new Contract(contractId).call('get_entitlement', scBytesHex(dealIdHex)),
      this.networkPassphrase,
    );
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result?.retval) {
      return null;
    }
    return parseKeyEntitlement(sim.result.retval);
  }

  async getTransactionFinality(txHash: string): Promise<TxFinalityResult> {
    const txResp = await this.rpcServer.getTransaction(txHash);
    if (txResp.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return { status: 'SUCCESS', ledger: txResp.ledger };
    }
    if (txResp.status === rpc.Api.GetTransactionStatus.FAILED) {
      return { status: 'FAILED', ledger: txResp.ledger };
    }
    return { status: 'NOT_FOUND' };
  }
}
