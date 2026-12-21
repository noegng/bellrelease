import { expect, test } from 'vitest';
import { resizeArgs, cases } from '../web/src/resize';
import signals from '../zk/public.json';

test('Soroban receives original then preview as fixed width field elements', () => {
  const [, original, preview] = resizeArgs(cases[0].input);
  for (const [i, arg] of [original, preview].entries()) {
    if (arg.type !== 'scvBytes') throw Error('Expected bytes');
    expect(Buffer.from(arg.bytes.value).toString('hex')).toBe(BigInt(signals[i]!).toString(16).padStart(64,'0'));
  }
});
