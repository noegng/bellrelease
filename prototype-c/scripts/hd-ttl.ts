import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { codeKey, contractDataKey, dealKey, instanceKey } from '../src/chain.ts';
import { PASSPHRASE, rawRpc } from '../src/testnet.ts';

const { contract } = JSON.parse(readFileSync(new URL('../deployments/hd-testnet.json', import.meta.url), 'utf8'));
if ((await rawRpc('getNetwork')).passphrase !== PASSPHRASE) throw new Error('Expected Stellar testnet');
const { terms } = JSON.parse(gunzipSync(readFileSync(new URL('../deployments/two-sided-offer.json.gz', import.meta.url))).toString('utf8'));
const keys = {
  instance: instanceKey(contract.id),
  wasm: codeKey(Buffer.from(contract.wasmSha256, 'hex')),
  saleA: contractDataKey(contract.id, dealKey(1n)),
  saleB: contractDataKey(contract.id, dealKey(2n)),
  twoSidedSale: contractDataKey(contract.id, dealKey(BigInt(terms.dealId))),
};
const encoded = Object.values(keys).map(key => key.toXDR('base64'));
const { latestLedger, entries } = await rawRpc('getLedgerEntries', { keys: encoded });
console.log(new Date().toISOString(), contract.id, 'ledger', latestLedger);
for (const [index, name] of Object.keys(keys).entries()) {
  const end = entries.find((entry: { key: string }) => entry.key === encoded[index])?.liveUntilLedgerSeq;
  if (!Number.isSafeInteger(end) || end < latestLedger) {
    console.error(name, 'missing or expired');
    process.exitCode = 1;
    continue;
  }
  console.log(name, 'live through', end, 'remaining ledgers', end - latestLedger);
}
