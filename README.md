# BellRelease · Sell a photo without sending the original first

Amara has the only photo of tonight’s rescue. The paper wants the original before it pays. Would you send it?

BellRelease lets editors verify that an encrypted photo matches its preview before paying. Photographers can collect the fee without trusting a third party with the key.

**[Play both sides of the sale →](https://noegng.github.io/bellrelease/)** · No wallet required

Choose **Deliver & get paid** to replay the sale. Your clicks never send a transaction.

## Why not just use a watermark?

A watermark discourages reuse of a preview. It gives the editor no way to check which image is inside an encrypted download. BellRelease lets the editor check that link locally, then ties the payment on Stellar to the verified offer.

## How it works

```mermaid
sequenceDiagram
    participant P as Photographer
    participant B as Buyer
    participant S as Stellar
    P->>B: Preview, encrypted photo and proofs
    B->>B: Verify every tile locally
    B->>S: Lock the fee for this offer
    P->>S: Pause refunds
    S-->>P: Confirm the claim window
    P->>S: Claim with the release secret
    S-->>P: Pay the photographer
    S-->>B: Publish the secret in the same transaction
    B->>B: Decrypt with the secret and private key
```

The preview averages each block of 8 × 8 pixels. The proofs establish that relationship. They cannot establish fine detail hidden by the reduction, authorship or authenticity.

## Check the sale

The rescue illustrates the exchange. The testnet sale used NASA’s public-domain Apollo 11 photo of Buzz Aldrin (AS11-40-5903).

[Open the proof page](https://noegng.github.io/bellrelease/#proof) and select **Verify the 25 test XLM payment**, then **Compare with Sale B’s refund**. Compare two outcomes on the [same Soroban contract](https://stellar.expert/explorer/testnet/contract/CCJ55VOIBLJ5SBNGNFNWVSTD3IYXNUNSLRS4QLTCFW5EP7NVBQWFIUTQ).

| Stellar testnet record | What happened |
|---|---|
| Sale A · [Funding](https://stellar.expert/explorer/testnet/tx/f49f1ea43098f44ff1d05c224799a97e2847a8d88cef5b1ff3c25d17821171db) | Soroban locked 25 test XLM against the offer digest. |
| Sale A · [Refund pause](https://stellar.expert/explorer/testnet/tx/75666f52d3e340f395d5fd5eae9b018c0b5275c5d43d6a71d3a3cb455c155851) | Amara opened a 720-ledger claim window before revealing the secret. |
| Sale A · [Payment](https://stellar.expert/explorer/testnet/tx/93f3a43213e9d7e396fdabe5d2e7f7e8e5473a41bb0af214c9f22d722e429ebe) | Amara was paid and the release secret was published. |
| Sale B · [Refund](https://stellar.expert/explorer/testnet/tx/96ebc43579cc0fcce87d46aea354ff90441f54997a86705ca5e18b8c4da74086) | A different sale expired without a claim. The buyer recovered the funds. |

The refused refund shown during sale A was a read-only simulation. The refund in sale B was a recorded transaction.

### Full HD measurements

| What was measured | Result |
|---|---|
| Input | 1920 × 1080 RGB |
| Buyer verification | 225 tile proofs checked locally |
| Buyer’s reconstruction | All 6,220,800 RGB bytes matched. File encoding can differ. |
| Local proof generation on the same photo | 12 min 41 s with the native prover, down from 28 min 34 s |

[Benchmark and reproduction](prototype-c/RAPPORT-HD.md) · [Sale record](prototype-c/deployments/hd-testnet.json)

## Run the verifier

With Node.js 24, pnpm and internet access, run the [read-only checks](prototype-c/scripts/hd-verify-testnet.ts) without a wallet, credentials or environment variables.

```sh
git clone https://github.com/noegng/bellrelease.git
cd bellrelease/prototype-c
pnpm install --frozen-lockfile
pnpm hd:verify
```

The verifier checks the published proofs, offer binding, payment and refund. If you compiled the contract locally it also compares the Wasm hash. Only the buyer can repeat the decryption. Testnet resets can invalidate live records.

<details>
<summary>Repository structure and reproduction</summary>

- [Full HD protocol and setup](prototype-c/README.md)
- [Buyer verification](prototype-c/src/hd/buyer.ts) and [tile circuit](prototype-c/circuits/zkcp_tile_lib.circom)
- [Soroban escrow](prototype-c/contract-hd/src/lib.rs) and [native prover](prototype-c/prover)
- [Interactive comic](web/) and [pixel comparison](web/src/tile.ts)

The root contracts, delivery and zk directories hold earlier experiments. Use the HD commands above for this sale.

</details>

## Next steps

- **Shorten preparation time.** Measure preparation time on a photographer’s laptop before a deadline.
- **Protect payment during outages.** Test recovery when a claim stalls. If the secret becomes visible and payment misses the claim window, the buyer could receive both the photo and a refund.
- **Share the setup across participants.** Run a multi-party Groth16 ceremony with independent contributors. The current setup used one local contribution.

[MIT license](LICENSE)
