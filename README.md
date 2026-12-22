# BellRelease · Sell a photo without sending the original first

Amara has the only photo of tonight’s rescue. The paper wants the original before it pays. Would you send it?

BellRelease lets editors verify that an encrypted photo matches its preview before paying. Photographers can collect the fee without trusting a third party with the key.

**[Play both sides of the sale →](https://noegng.github.io/bellrelease/)** · No wallet required

![Amara and the editor face the same dilemma. Who sends first?](docs/who-sends-first.png)

| Verify | Lock | Deliver |
|---|---|---|
| The editor checks the encrypted photo against its preview. | A Stellar contract holds the agreed fee. | One transaction pays Amara and publishes the key that lets the editor decrypt the photo. |

Choose **Deliver & get paid** to replay the sale. Your clicks never send a transaction. In scene 5, your browser verifies a real zero-knowledge proof: one encrypted tile from our recorded sale of a NASA photo, against its preview. Change one pixel and it is refused. For all 225 proofs, run the verifier below. In the last scene, ask for a refund before and after the deadline.

## Who it’s for

Freelance photographers and picture editors who agree on a price directly can trade without handing a third party the key. It suits exclusives with some time before the deadline, like the one in the comic. It does not suit minute-by-minute news: preparing a Full HD offer took 6 to 13 minutes on our computer. The editor still has to judge the story, the rights and the image quality.

BellRelease adapts zero-knowledge contingent payments (ZKCP) to tiled photos. The editor verifies the proofs locally. Stellar settles the sale against the agreed key commitment.

## Why not use something simpler?

| Option | What still depends on trust |
|---|---|
| Watermarked preview | It gives the editor no way to check which image is inside an encrypted download. |
| Pay-to-download gallery | The buyer sees previews, then pays before downloading. The gallery holds the original, and the buyer trusts it to deliver the right file. |
| Photo agency or stock platform | It holds the original and the money, sets the terms and takes a share. In return it handles disputes and licensing, which BellRelease does not. |
| Escrow service | Someone must hold the file or judge a dispute. |
| Contract and invoice | The photographer delivers first and chases the payment later. |
| **BellRelease** | The editor checks the link between preview and encrypted photo before paying. The contract, not a person, releases the fee. The editor still trusts the photographer on sharpness, rights and authenticity, and both sides trust that nobody kept the secret of our [one-person setup](#design-choices-and-next-steps). |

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

### What is new here

Zero-knowledge contingent payments date from [2011](https://doi.org/10.1145/3133956.3134060). Researchers have proved photo transformations [tile by tile](https://eprint.iacr.org/2024/1074) and built a [fair exchange for images with a public preview](https://arxiv.org/abs/2503.10411), using Groth16 and a Solidity contract. BellRelease builds on those ideas. What it adds is a working Full HD sale on Stellar:

- **Refunds pause before the key appears.** `lock_claim` gives the seller 720 ledgers to collect, so revealing the key near the deadline does not race a refund.
- **The buyer signs only for what it verified.** Every tile proof carries one value covering the network, contract, terms and full tile list. The contract recomputes it, and the buyer’s tool compares both before signing.
- **Full HD on a laptop.** The 225 proofs stay off chain. Stellar checks one Poseidon hash.

The preview averages each block of 8 × 8 pixels. The proofs establish that relationship. They cannot establish fine detail, authorship or authenticity. In particular, a seller could enlarge a small picture, encrypt that, and still pass every check.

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

One script played both sides of sales A and B. For the sale below, the buyer and seller commands ran as separate processes with separate key folders. We ran both, on one computer. Nobody outside the project has traded with BellRelease yet.

| Two-sided sale · 4 tiles, 5 test XLM | Sent by |
|---|---|
| [Funding](https://stellar.expert/explorer/testnet/tx/ff8d2dca6e7a60fc3f6d1308522838f0215df655653ca33dc9f582140c831560) | Buyer, after checking the seller’s file |
| [Refund pause](https://stellar.expert/explorer/testnet/tx/364b15c4731b50f93a8bd0aaebe544c67e3a6a9356fe9ad7ab83171b8831ef6e) | Seller |
| [Payment and key](https://stellar.expert/explorer/testnet/tx/dca0950fcca9f20c4c269fa830f5ca0f1ef6d232900302b61ca2ef72f4c31be9) | Seller |

The refused refund shown during sale A was a read-only simulation, made before the deadline. The sale below tests the harder case: asking after it.

| Refund pause · agreed deadline at ledger 6,384,207 | Ledger |
|---|---|
| [Funding](https://stellar.expert/explorer/testnet/tx/2a6e9955a9bc129774d60015f0d6f93364011340504b024f239f7ba4075b2e1d), then [refund pause](https://stellar.expert/explorer/testnet/tx/d2fffc838e73aadec0a9db57d1947ac5e4c96fdc7711526ac5eceba31c904e5a) | 6,384,070 and 6,384,071 |
| Buyer asks for a refund after the deadline: [refused](https://stellar.expert/explorer/testnet/tx/f1f31c533d283bba514843d43a04de31599101e37b6a1f126facd011bf205b36) | 6,384,210 |
| Seller’s first claim, with too low a fee: [failed](https://stellar.expert/explorer/testnet/tx/4301134dc041b3e976bdf2e6d87d720fe6153837cb4b21c3573265a916a08e56) | 6,384,211 |
| Seller retries with `pnpm sale claim`: [paid](https://stellar.expert/explorer/testnet/tx/44b48111d4c1ddd2418d2ff073c8a1d78b18cfb4ee70801c68dcdde675d7a2f3) | 6,384,227 |

The failed claim was a bug this run exposed. Storage on testnet had become over 100 times dearer that day, and our tool still offered a fixed fee, so the key was public before the payment landed. The pause kept the refund closed and the retry was paid. `pnpm sale claim` now estimates fees from a public funding simulation without revealing the key. It budgets one eighth of that quote initially and one quarter on retry, with a 0.2 XLM floor and 2 XLM held in reserve. The retry budget is capped by available funds. This estimate can still fall short. We ran both sides of this small test sale (4 tiles, 5 test XLM). [Full record](prototype-c/deployments/refund-pause.json).

### Full HD measurements

| What was measured | Result |
|---|---|
| Input | 1920 × 1080 RGB |
| Buyer verification | 225 tile proofs checked locally |
| Buyer’s reconstruction | All 6,220,800 RGB bytes matched. File encoding can differ. |
| NASA photo · 225 proofs | 12 min 41 s with the native prover, down from 28 min 34 s |
| Generated Full HD texture · 225 proofs | 6 min 11 s with the same native prover under lighter load |

These are two individual runs on different images. The second timing is not a typical wait time.

[Benchmark and reproduction](prototype-c/RAPPORT-HD.md) · [Sales A and B](prototype-c/deployments/hd-testnet.json) · [Two-sided sale](prototype-c/deployments/two-sided-sale.json)

## How to run the verifier

With Node.js 24, pnpm and internet access, run the [read-only checks](prototype-c/scripts/hd-verify-testnet.ts) without a wallet, credentials or environment variables.

```sh
git clone https://github.com/noegng/bellrelease.git
cd bellrelease
pnpm hd:install
pnpm verify
```

The verifier checks the published proofs and offer binding. It decodes each receipt of the four sales to confirm the contract, function, sale and amount. If you compiled the contract locally it also compares the Wasm hash. Only the buyer can repeat the decryption. Testnet resets can invalidate live records.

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

## Sell a photo to someone

Two people can trade on testnet with the deployed contract. Each keeps a private folder. Only `buyer.json` and `offer.json` change hands. Test accounts are created and funded for you.

| Who | Command |
|---|---|
| Buyer | `pnpm sale buyer-init` |
| Seller | `pnpm sale offer photo.jpg --for buyer.json --price 5` |
| Buyer | `pnpm sale fund offer.json --max-price 5` checks every proof and saves the preview. Add `--pay` to lock the price. |
| Seller | `pnpm sale claim` |
| Buyer | `pnpm sale open` |

If the seller never claims, `pnpm sale refund` returns the price after the deadline, about an hour. The buyer needs only `pnpm hd:install`. The seller also needs the setup below. The default size is 256 × 144 (4 tiles). Use `--fit 1080p` for Full HD. The commands are in [`sale.ts`](prototype-c/scripts/sale.ts).

## Try the proofs offline

For a fresh clone, install the HD dependencies above and use Circom 2.2.3 and Rust. The [public testnet proving key](https://github.com/noegng/bellrelease/releases/tag/hd-proving-key-v1) (307 MiB) lets you skip generating a new key. See the [setup instructions](prototype-c/README.md#try-your-own-photo) for the download, checksum and alternative local setup. You do not need this file to verify the recorded sale.

After setup, run these commands from the repository root with an absolute photo path:

```sh
pnpm hd:try /path/to/photo.jpg --fit quick --check
pnpm hd:try /path/to/photo.jpg --fit quick
```

`--check` validates the image, prerequisites and time estimate in a few seconds. `--fit quick` creates an isolated 256 × 144 RGB copy (4 tiles) and runs in about 10–15 s with the native Rust prover, plus its compilation the first time (about 10–13 min for `--fit 1920x1080`, 225 tiles).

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
- **Protect payment during outages.** After a confirmed failure, `pnpm sale claim` rereads the ledger and retries once. On a timeout, network error or another failure, rerun it immediately before the reveal deadline. A saved funding attempt is checked against the ledger when the buyer reruns `pnpm sale fund`, even after the offer expires. If payment still misses it, the buyer could receive both the photo and a refund. We recovered from one failed claim this way, but have not tested a real network outage.
- **Share the setup across participants.** Run a multi-party Groth16 ceremony with independent contributors. The current setup used one local contribution. Whoever kept its secret could forge a proof for a photo that does not match, so do not use this setup with real money.
- **Next contract version.** A stranger who learns a sale number or key commitment before funding can occupy it with a tiny deposit. The seller then has to prepare a new offer. Tying both to the buyer’s account would prevent it. See [known limits](CONTRACTS.md#known-limits).

[MIT license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
