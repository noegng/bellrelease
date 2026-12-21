import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Account, Address, Asset, Keypair, Networks, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { buildClaimTx, claimFootprint, dealKey, parseDeal, CLAIM_RESOURCES } from '../src/chain.ts';

// Public test identifiers only (random keypairs generated for this test, never funded).
const contract = 'CDAMK6EQSNI6QK42TTL7PGEXFO5VRSJI2KY357ZV5XBJ62HPXDYY7GPA';
const token = Asset.native().contractId(Networks.TESTNET);
const seller = Keypair.random().publicKey();
const wasmHash = Buffer.alloc(32, 7);
const keySecret = 0x0123456789abcdefn;

const keyB64 = (k: xdr.LedgerKey) => k.toXDR('base64');

test('clé de stockage du deal : DataKey::Deal(u64) encodé comme le contrat', () => {
  const v = dealKey(7n);
  assert.equal(v.toXDR('base64'), xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Deal'), nativeToScVal(7n, { type: 'u64' })]).toXDR('base64'));
  assert.deepEqual(JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x))), { vec: [{ symbol: 'Deal' }, { u64: '7' }] });
});

test('empreinte de claim construite hors réseau : instance, code, SAC en lecture ; deal, solde du séquestre, compte vendeur en écriture', () => {
  const fp = claimFootprint({ contract, dealId: 7n, token, seller, wasmHash });
  const scAddr = (c: string) => Address.fromString(c).toScAddress();
  const data = (c: string, key: xdr.ScVal) =>
    xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: scAddr(c), key, durability: xdr.ContractDataDurability.persistent }));
  const expectedRo = [
    data(contract, xdr.ScVal.scvLedgerKeyContractInstance()),
    xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: wasmHash })),
    data(token, xdr.ScVal.scvLedgerKeyContractInstance()),
  ].map(keyB64);
  const expectedRw = [
    data(contract, dealKey(7n)),
    data(token, xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Balance'), xdr.ScVal.scvAddress(scAddr(contract))])),
    xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(seller).xdrPublicKey() })),
  ].map(keyB64);
  assert.deepEqual(fp.readOnly.map(keyB64).sort(), expectedRo.sort());
  assert.deepEqual(fp.readWrite.map(keyB64).sort(), expectedRw.sort());
});

test('transaction claim : bornée par le ledger de fin de fenêtre, sans autorisation, arguments (deal, secret)', () => {
  const tx = buildClaimTx({
    source: new Account(seller, '41'),
    passphrase: Networks.TESTNET,
    contract,
    dealId: 7n,
    keySecret,
    token,
    seller,
    wasmHash,
    maxLedger: 5000,
    inclusionFee: 10_000,
    resources: CLAIM_RESOURCES,
  });
  assert.equal(tx.ledgerBounds?.maxLedger, 5000);
  assert.equal(tx.operations.length, 1);
  // Read through the XDR JSON form, independent of the SDK's object API.
  const json = (x: unknown) => JSON.parse(JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? v.toString() : v instanceof Uint8Array ? Buffer.from(v).toString('hex') : v)));
  const op = tx.operations[0] as { type: string; func: unknown; auth?: unknown[] };
  assert.equal(op.type, 'invokeHostFunction');
  assert.deepEqual(op.auth ?? [], [], 'claim needs no signature from anyone');
  assert.deepEqual(json(op.func), {
    invoke_contract: { contract_address: contract, function_name: 'claim', args: [{ u64: '7' }, { bytes: keySecret.toString(16).padStart(64, '0') }] },
  });
  const ext = json((tx.toEnvelope() as unknown as { v1: { tx: { ext: unknown } } }).v1.tx.ext).v1;
  assert.equal(Number(ext.resources.instructions), CLAIM_RESOURCES.instructions);
  assert.equal(Number(ext.resource_fee), CLAIM_RESOURCES.resourceFee);
  assert.equal(Number(tx.fee), 10_000 + CLAIM_RESOURCES.resourceFee);
});

test('transaction claim : refuse une fenêtre non bornée ou un vendeur qui n’est pas un compte G', () => {
  const input = {
    source: new Account(seller, '41'),
    passphrase: Networks.TESTNET,
    contract,
    dealId: 7n,
    keySecret,
    token,
    seller,
    wasmHash,
    maxLedger: 0,
    inclusionFee: 100,
    resources: CLAIM_RESOURCES,
  };
  assert.throws(() => buildClaimTx(input), /maxLedger/);
  assert.throws(() => buildClaimTx({ ...input, maxLedger: 10, seller: contract }), /G account/);
});

test('lecture du deal : état, échéances, verrou et secret publié', () => {
  const b32 = (n: bigint) => xdr.ScVal.scvBytes(Buffer.from(n.toString(16).padStart(64, '0'), 'hex'));
  const addr = (s: string) => xdr.ScVal.scvAddress(Address.fromString(s).toScAddress());
  const entry = (k: string, v: xdr.ScVal) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val: v });
  const offer = xdr.ScVal.scvMap(
    ['buyer_pk_x', 'buyer_pk_y', 'ct_commitment', 'eph_pk_x', 'eph_pk_y', 'key_lock', 'orig_commitment', 'preview_commitment'].map((k, i) => entry(k, b32(BigInt(i + 1)))),
  );
  const buyer = Keypair.random().publicKey();
  const deal = xdr.ScVal.scvMap([
    entry('amount', nativeToScVal(250_000_000n, { type: 'i128' })),
    entry('buyer', addr(buyer)),
    entry('claim_deadline', xdr.ScVal.scvU32(900)),
    entry('key_secret', b32(keySecret)),
    entry('offer', offer),
    entry('reveal_deadline', xdr.ScVal.scvU32(1620)),
    entry('seller', addr(seller)),
    entry('state', xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('ClaimLocked')])),
    entry('token', addr(token)),
  ]);
  const d = parseDeal(deal);
  assert.equal(d.state, 'ClaimLocked');
  assert.equal(d.amount, 250_000_000n);
  assert.equal(d.claimDeadlineLedger, 900);
  assert.equal(d.revealDeadlineLedger, 1620);
  assert.equal(d.keyLock, 6n);
  assert.equal(d.keySecret, keySecret);
  assert.equal(d.buyer, buyer);
  assert.equal(d.seller, seller);
  assert.equal(d.token, token);
});
