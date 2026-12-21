# Full HD benchmark and testnet evidence

The recorded sale used NASA Apollo 11 photograph AS11-40-5903. The second input was a generated texture, used locally to measure performance. Only the NASA image was sold. The [testnet record](deployments/hd-testnet.json) identifies the funding, lock, claim and independent refund transactions. See [the receipts](../README.md#check-the-sale).

## Measurements

Apple M5, 10 cores, 24 GB RAM. Each input produced 225 proofs for a 1920 × 1080 RGB image. Both native runs used one prover process, two tiles in flight and ten Rayon threads.

| Measurement | [NASA](results/hd-measures-native.json) | [Synthetic texture](results/hd-measures-native-second.json) |
|---|---:|---:|
| Proof generation | 761.38 s | 371.22 s |
| Buyer verification | 10.80 s | 7.65 s |
| Decryption and reconstruction | 24.09 s | 15.47 s |
| Native prover peak memory | 1,535 MiB | 1,407 MiB |
| Slowest tile | 7.76 s | 8.39 s |

Both runs recovered the prepared RGB bytes exactly. The second run started under lighter load. The difference cannot be attributed to image content alone. On the same NASA input, the [earlier implementation](results/hd-measures.json) took 1,713.78 seconds to produce proofs. These are individual runs.

## Reproduction

Follow the [setup guide](README.md#try-your-own-photo), then run from this directory:

```sh
node scripts/hd-gen-second-photo.ts
pnpm hd:try out/hd-second/contrast-texture-1920x1080.png
```

Run `pnpm hd:verify` to check the recorded sale. A third party can check the encrypted offer, preview and payment. Repeating the original decryption requires the buyer’s private key. The RGB comparison above comes from the original run.

The [full experiment log in French](https://github.com/noegng/bellrelease/blob/3cf39de/prototype-c/RAPPORT-HD.md) preserves the original measurements, negative cases, timings and transaction history.
