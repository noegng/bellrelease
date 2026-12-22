import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { findReceiptProblem, type ExpectedCall, type HorizonOperation } from '../src/hd/receipt.ts';

const contract = 'CCJ55VOIBLJ5SBNGNFNWVSTD3IYXNUNSLRS4QLTCFW5EP7NVBQWFIUTQ';
const seller = 'GCPEB4JEFBKYPIVBBSOVFD2PSDFZZTYWRFF2KVV5CIEIG2LOQLZSXMBH';
const buyer = 'GCBOWY2J4LA7E4IE5KS62YVT64GN3CBILUOQ44XDKNJLTQRWRH74VSMS';
const dealId = '17446744073709551615'; // beyond 2^53: ids are random 64-bit numbers

const arg = (v: xdr.ScVal, type: string) => ({ type, value: v.toXDR('base64') });
const address = (a: string) => arg(Address.fromString(a).toScVal(), 'Address');
const id = arg(nativeToScVal(BigInt(dealId), { type: 'u64' }), 'U64');
const pay = { asset_type: 'native', type: 'transfer', from: contract, to: seller, amount: '25.0000000' };
const claim: HorizonOperation = {
  type: 'invoke_host_function',
  parameters: [address(contract), arg(xdr.ScVal.scvSymbol('claim'), 'Sym'), id],
  asset_balance_changes: [pay],
};
const expected: ExpectedCall = { contract, fn: 'claim', dealId, transfer: { from: contract, to: seller, stroops: '250000000' } };

test('a receipt matches only its own contract, function, deal and payment', () => {
  const problem = (change: Partial<HorizonOperation>) => findReceiptProblem([{ ...claim, ...change }], expected);
  assert.equal(problem({}), undefined);
  assert.equal(findReceiptProblem([], expected), 'not a single contract call');
  assert.equal(findReceiptProblem([claim, claim], expected), 'not a single contract call');
  assert.equal(problem({ type: 'payment' }), 'not a single contract call');
  assert.equal(problem({ parameters: [address('CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'), ...claim.parameters!.slice(1)] }), 'another contract');
  assert.equal(problem({ parameters: [claim.parameters![0]!, arg(xdr.ScVal.scvSymbol('refund'), 'Sym'), id] }), 'not a claim call');
  assert.equal(findReceiptProblem([claim], { ...expected, dealId: '17446744073709551614' }), 'another deal');
  for (const change of [{ to: buyer }, { from: buyer }, { amount: '24.9999999' }, { asset_type: 'credit_alphanum4' }, { type: 'mint' }]) {
    assert.equal(problem({ asset_balance_changes: [{ ...pay, ...change }] }), 'payment differs');
  }
  assert.equal(problem({ asset_balance_changes: null }), 'payment differs');
});

test('fund_hd names the buyer before the deal, and lock_claim moves nothing', () => {
  const fund: HorizonOperation = {
    type: 'invoke_host_function',
    parameters: [address(contract), arg(xdr.ScVal.scvSymbol('fund_hd'), 'Sym'), address(buyer), id],
    asset_balance_changes: [{ ...pay, from: buyer, to: contract }],
  };
  assert.equal(findReceiptProblem([fund], { contract, fn: 'fund_hd', dealId, transfer: { from: buyer, to: contract, stroops: '250000000' } }), undefined);
  const lock: HorizonOperation = { type: 'invoke_host_function', parameters: [address(contract), arg(xdr.ScVal.scvSymbol('lock_claim'), 'Sym'), id], asset_balance_changes: null };
  assert.equal(findReceiptProblem([lock], { contract, fn: 'lock_claim', dealId }), undefined);
  assert.equal(findReceiptProblem([{ ...lock, asset_balance_changes: [pay] }], { contract, fn: 'lock_claim', dealId }), 'unexpected payment');
});
