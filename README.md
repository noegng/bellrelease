# BellRelease · Sell a photo without sending the original first

Amara has the only photo of tonight’s rescue. The paper wants the original before it pays. Would you send it?

BellRelease lets editors verify that an encrypted photo matches its preview before paying. Photographers can collect the fee without trusting a third party with the key.

**[Play both sides of the sale →](https://noegng.github.io/bellrelease/)** · No wallet required

![Amara and the editor face the same dilemma. Who sends first?](docs/who-sends-first.png)

| Verify | Lock | Deliver |
|---|---|---|
| The editor checks the encrypted photo against its preview. | Stellar holds the agreed fee. | Amara claims the fee and the editor can decrypt the photo. |

Choose **Deliver & get paid** to replay the sale. Your clicks never send a transaction. In scene 5, compare the original preview with a copy changed by one pixel. Your browser checks one tile. For all 225 proofs, run the verifier below. In the last scene, ask for a refund before and after the deadline.

## Who it’s for

Freelance photographers and picture editors who agree on a price directly can trade without handing a third party the key. Allow time to prepare the offer before a deadline. The editor can check the preview, but still has to judge the story, rights and image quality.

BellRelease adapts zero-knowledge contingent payments (ZKCP) to tiled photos. The editor verifies the proofs locally. Stellar settles the sale against the agreed key commitment.

## Why not just use a watermark?

A watermark discourages reuse of a preview. It gives the editor no way to check which image is inside an encrypted download. BellRelease lets the editor check that link locally, then ties the payment on Stellar to the verified offer.

## How it works

The [Full HD escrow](CONTRACTS.md) lives in `prototype-c/contract-hd`. The [buyer](prototype-c/src/hd/buyer.ts) checks the proofs before authorizing payment.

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

Sale A cost 25 test XLM. Horizon recorded another 0.0787024 test XLM in fees for funding, locking and claiming combined (731,055 + 10,874 + 45,095 stroops). This excludes deployment and local computation. See the [transaction records](prototype-c/RAPPORT-HD.md).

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
| NASA photo · 225 proofs | 12 min 41 s with the native prover, down from 28 min 34 s |
| Generated Full HD texture · 225 proofs | 6 min 11 s with the same native prover under lighter load |

These are two individual runs on different images. The second timing is not a typical wait time.

[Benchmark and reproduction](prototype-c/RAPPORT-HD.md) · [Sale record](prototype-c/deployments/hd-testnet.json)

## How to run the verifier

With Node.js 24, pnpm and internet access, run the [read-only checks](prototype-c/scripts/hd-verify-testnet.ts) without a wallet, credentials or environment variables.

```sh
git clone https://github.com/noegng/bellrelease.git
cd bellrelease
pnpm hd:install
pnpm verify
```

The verifier checks the published proofs, offer binding, payment and refund. If you compiled the contract locally it also compares the Wasm hash. Only the buyer can repeat the decryption. Testnet resets can invalidate live records.

To compare the deployed contract with a local build, run these commands from `prototype-c` with Rust, the wasm32v1-none target and Stellar CLI installed.

```sh
pnpm contract-hd:build
pnpm hd:verify
```

Look for `local build of contract-hd has the deployed hash`. Without the local Wasm the verifier only compares the deployed code with the recorded hash.

### Integrate the buyer check

From the repository root after `pnpm hd:install`, run the [offline editor example](prototype-c/examples/check-offer.ts).

```sh
node prototype-c/examples/check-offer.ts
```

It verifies the archived offer against the published preview and expected sale terms without contacting Stellar. In your app, use the editor’s own public key and independently agreed terms. Run `pnpm verify` for the separate ledger comparison.

## Try it with your own photo

For a fresh clone, install the HD dependencies above and use Circom 2.2.3 and Rust. The [public testnet proving key](https://github.com/noegng/bellrelease/releases/tag/hd-proving-key-v1) (307 MiB) lets you skip generating a new key. See the [setup instructions](prototype-c/README.md#try-your-own-photo) for the download, checksum and alternative local setup. You do not need this file to verify the recorded sale.

After setup, run these commands from the repository root with an absolute photo path:

```sh
pnpm hd:try /path/to/photo.jpg --fit quick --check
pnpm hd:try /path/to/photo.jpg --fit quick
```

`--check` validates the image, prerequisites and time estimate in under a second. `--fit quick` creates an isolated 256 × 144 RGB copy (4 tiles) and runs in about 10–15 s with the native Rust prover (about 10–13 min for `--fit 1920x1080`, 225 tiles).

**What the output proves.** Locally generated Groth16 proofs bind the encrypted tiles to the 8 × 8 block-averaged preview, tampered offers are rejected before acceptance, and only the matching agency key recovers the exact RGB pixels. Your original file is never modified, all outputs stay inside the gitignored `prototype-c/out/user-runs/` folder, and no secret is printed or written.

**What it does not prove.** No network call or Stellar testnet sale takes place: buyer keys, sale terms and key release are simulated in memory. As with the live sale, proofs verify the preview-to-encrypted-pixels relationship, not fine detail hidden by the 8 × 8 reduction, authorship or authenticity (and with `--fit`, the proof covers the resized RGB copy).

<details>
<summary>Repository structure and reproduction</summary>

- [Full HD protocol and setup](prototype-c/README.md)
- [Buyer verification](prototype-c/src/hd/buyer.ts) and [tile circuit](prototype-c/circuits/zkcp_tile_lib.circom)
- [Soroban escrow](prototype-c/contract-hd/src/lib.rs) and [native prover](prototype-c/prover)
- [Interactive comic](web/) and [pixel comparison](web/src/tile.ts)

[`legacy/`](legacy/) holds two earlier experiments, a post-quantum signed escrow and a delivery with a key custodian. They play no part in the sale above, and `pnpm verify:legacy` and `pnpm verify:delivery` still check them. The HD circuit still imports shared components from `zk/`. Keep the full checkout.

</details>

## Design choices and next steps

- **Shorten preparation time.** Measure preparation time on a photographer’s laptop before a deadline.
- **Protect payment during outages.** Test recovery when a claim stalls. If the secret becomes visible and payment misses the claim window, the buyer could receive both the photo and a refund.
- **Share the setup across participants.** Run a multi-party Groth16 ceremony with independent contributors. The current setup used one local contribution.

[MIT license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
