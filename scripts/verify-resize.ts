import { scValToNative } from '@stellar/stellar-sdk/base';
import { cases, resizeArgs, verifier } from '../web/src/resize';
import { simulate } from '../web/src/stellar';

for (const {label, input, expected} of cases) {
  const result = await simulate(verifier, 'verify', ...resizeArgs(input));
  if (!result.ok || scValToNative(result.retval) !== expected) throw Error(label + ' check failed');
  console.log(label, expected, 'testnet ledger', result.latestLedger);
}
