# BellRelease · Sell a photo without sending the original first

Amara has the only photo of tonight’s rescue. The paper wants the original before it pays. Would you send it?

BellRelease lets a picture editor check that an encrypted photo matches its preview before paying. The photographer is paid in the same Stellar transaction that publishes the key, so neither side has to go first and no third party holds the photo or the key.

**[Play both sides of the sale →](https://noegng.github.io/bellrelease/)** · **[Watch the demo (2:28)](https://youtu.be/BokRz5YBkrQ)** · No wallet required

[Compare the payment, refund and refused refund →](https://noegng.github.io/bellrelease/#proof) · Live on Stellar testnet

![Amara and the editor face the same dilemma. Who sends first?](docs/who-sends-first.png)

| Verify | Lock | Deliver |
|---|---|---|
| The editor checks the encrypted photo against its preview. | A Stellar contract holds the agreed fee. | One transaction pays Amara and publishes the key that lets the editor decrypt the photo. |

What already works, and you can check it yourself:

- **A real Full HD sale.** 225 zero-knowledge proofs, 25 test XLM paid, and a photo recovered with every one of its 6,220,800 RGB bytes intact.
- **Fast for the buyer.** Checking all 225 proofs took about 11 seconds on our laptop.
- **Tampering is caught.** Change one pixel of the preview and the offer is refused. Try it in scene 5 of the comic, where your browser verifies a real proof from the sale.
- **The seller is protected at the deadline.** On testnet, a buyer asked for a refund after the deadline while the seller was collecting. The contract refused it and the seller was paid.

## Who it’s for

Freelance photographers and picture editors who agree on a price directly and want to trade an exclusive without an intermediary. The photographer prepares the offer once, in 6 to 13 minutes for Full HD on our laptop. The editor checks it in seconds.

## Why not use something simpler?

| Option | What still depends on trust |
|---|---|
| Watermarked preview | The editor cannot check which image is inside an encrypted download. |
| Pay-to-download gallery | The gallery holds the original, and the buyer trusts it to deliver the right file. |
| Photo agency or stock platform | It holds the original and the money, and takes a share. In return it handles disputes and licensing, which BellRelease does not. |
| Escrow service | Someone must hold the file or judge a dispute. |
| Contract and invoice | The photographer delivers first and chases the payment later. |
| **BellRelease** | The editor checks the link between preview and encrypted photo before paying, and the contract, not a person, releases the fee. Sharpness, rights and the proof setup [still rely on trust](#limits-and-next-steps). |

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

- **Refunds pause before the key appears.** `lock_claim` gives the seller 720 ledgers (about an hour) to collect, so revealing the key near the deadline does not race a refund.
- **The buyer signs only for what it verified.** Every tile proof carries one value covering the network, contract, terms and full tile list. The contract recomputes it, and the buyer’s tool compares both before signing.
- **Full HD on a laptop.** The 225 proofs stay off chain. To release the payment, Stellar checks one Poseidon hash.

The code: [escrow contract](prototype-c/contract-hd/src/lib.rs) and [its rules](CONTRACTS.md), [buyer checks](prototype-c/src/hd/buyer.ts), [tile circuit](prototype-c/circuits/zkcp_tile_lib.circom), [native prover](prototype-c/prover), [comic](web/).

BellRelease adapts zero-knowledge contingent payments, an idea from 2011 [analysed in 2017](https://doi.org/10.1145/3133956.3134060). Researchers have since proved photo edits [tile by tile](https://eprint.iacr.org/2024/1074) and built a [fair exchange with a public preview](https://arxiv.org/abs/2503.10411). BellRelease brings them together in a working Full HD sale on Stellar.

## Check the sale

[Open the proof page](https://noegng.github.io/bellrelease/#proof) and select **Verify the 25 test XLM payment**, then **Compare with Sale B’s refund**. All sales use the [same Soroban contract](https://stellar.expert/explorer/testnet/contract/CCJ55VOIBLJ5SBNGNFNWVSTD3IYXNUNSLRS4QLTCFW5EP7NVBQWFIUTQ). The photo is NASA’s public-domain Apollo 11 picture of Buzz Aldrin (AS11-40-5903).

| Testnet sale | What it shows | Transactions |
|---|---|---|
| A · Full HD, 25 test XLM | Amara was paid and the key was published. The buyer recovered all 6,220,800 RGB bytes. | [Funding](https://stellar.expert/explorer/testnet/tx/f49f1ea43098f44ff1d05c224799a97e2847a8d88cef5b1ff3c25d17821171db) · [Refund pause](https://stellar.expert/explorer/testnet/tx/75666f52d3e340f395d5fd5eae9b018c0b5275c5d43d6a71d3a3cb455c155851) · [Payment](https://stellar.expert/explorer/testnet/tx/93f3a43213e9d7e396fdabe5d2e7f7e8e5473a41bb0af214c9f22d722e429ebe) |
| B · 10 test XLM | The seller never claimed. The buyer was refunded and the key stayed private. | [Refund](https://stellar.expert/explorer/testnet/tx/96ebc43579cc0fcce87d46aea354ff90441f54997a86705ca5e18b8c4da74086) |
| Two-sided · 4 tiles, 5 test XLM | Buyer and seller ran as separate processes with separate key folders. | [Funding](https://stellar.expert/explorer/testnet/tx/ff8d2dca6e7a60fc3f6d1308522838f0215df655653ca33dc9f582140c831560) · [Refund pause](https://stellar.expert/explorer/testnet/tx/364b15c4731b50f93a8bd0aaebe544c67e3a6a9356fe9ad7ab83171b8831ef6e) · [Payment](https://stellar.expert/explorer/testnet/tx/dca0950fcca9f20c4c269fa830f5ca0f1ef6d232900302b61ca2ef72f4c31be9) |
| Late refund · 4 tiles, 5 test XLM | The buyer asked for a refund 3 ledgers after the agreed deadline. The pause refused it, and the seller was paid. | [Refund pause](https://stellar.expert/explorer/testnet/tx/d2fffc838e73aadec0a9db57d1947ac5e4c96fdc7711526ac5eceba31c904e5a) · [Refused refund](https://stellar.expert/explorer/testnet/tx/f1f31c533d283bba514843d43a04de31599101e37b6a1f126facd011bf205b36) · [Failed claim](https://stellar.expert/explorer/testnet/tx/4301134dc041b3e976bdf2e6d87d720fe6153837cb4b21c3573265a916a08e56) · [Payment](https://stellar.expert/explorer/testnet/tx/44b48111d4c1ddd2418d2ff073c8a1d78b18cfb4ee70801c68dcdde675d7a2f3) |

Full records: [sales A and B](prototype-c/deployments/hd-testnet.json) · [two-sided sale](prototype-c/deployments/two-sided-sale.json) · [late refund](prototype-c/deployments/refund-pause.json) · [measurements](prototype-c/RAPPORT-HD.md)

## How to run the verifier

You need Node.js 24, pnpm and internet access. No wallet, credentials or environment variables.

```sh
git clone https://github.com/noegng/bellrelease.git
cd bellrelease
pnpm hd:install
pnpm verify
```

The [verifier](prototype-c/scripts/hd-verify-testnet.ts) checks all 225 proofs of sale A and the receipts of the four sales against Stellar. Only the buyer, who holds the private key, can repeat the decryption.

To compare the deployed contract with your own build, install Rust, the `wasm32v1-none` target and Stellar CLI, then run:

```sh
pnpm --dir prototype-c contract-hd:build
pnpm verify
```

Look for `local build of contract-hd has the deployed hash`.

To add the buyer check to your own app, start from the [offline example](prototype-c/examples/check-offer.ts): `node prototype-c/examples/check-offer.ts`. Use the editor’s own public key and independently agreed terms.

## Sell a photo to someone

Two people can trade on testnet with the deployed contract. Each keeps a private folder, and only `buyer.json` and `offer.json` change hands. Each command prints where it saved the file to send. Test accounts are created and funded for you.

| Who | Command |
|---|---|
| Buyer | `pnpm sale buyer-init` |
| Seller | `pnpm sale offer photo.jpg --for buyer.json --price 5` |
| Buyer | `pnpm sale fund offer.json --max-price 5` checks every proof and saves the preview. Add `--pay` to lock the price. |
| Seller | `pnpm sale claim` |
| Buyer | `pnpm sale open` |

The buyer needs only `pnpm hd:install`. The seller also needs the [setup below](#try-the-proofs-offline).

- **Size.** The default is a quick 256 × 144 trial (4 tiles). The seller adds `--fit 1080p` for Full HD, and the buyer then sees `225 proofs verified` before paying.
- **Refund.** The deadline falls about an hour after the seller starts `offer`, proving time included. The buyer must pay at least 150 ledgers (about 12 minutes) before it. If the seller never claims, `pnpm sale refund` then returns the price. If the seller paused refunds but did not collect, the wait can reach about two hours.

## Try the proofs offline

This runs the whole exchange on your own photo, in memory, with no network call or payment. It needs Circom 2.2.3, Rust, and macOS or ffmpeg to convert the photo. Follow the [setup](prototype-c/README.md#try-your-own-photo), which downloads our [public proving key](https://github.com/noegng/bellrelease/releases/tag/hd-proving-key-v1) (307 MiB). Then, from the repository root, with an absolute photo path:

```sh
pnpm hd:try /path/to/photo.jpg --fit quick --check
pnpm hd:try /path/to/photo.jpg --fit quick
```

The first command checks the photo and the setup. The second proves a 256 × 144 copy in about 15 seconds on our laptop, after compiling the prover the first time. Your original is never modified, and results go to the gitignored `prototype-c/out/user-runs/`.

## Limits and next steps

BellRelease runs on testnet and is not ready for real money. Here is what stands between the two.

- **Share the setup across participants.** The proving key comes from one local contribution. Whoever kept its secret could forge a proof for a photo that does not match. The next step is a ceremony with independent contributors.
- **Test with outside users.** We ran both sides of every recorded sale.
- **Prove more than the preview.** The proofs link the encrypted photo to a preview that averages blocks of 8 × 8 pixels. They do not establish fine detail, authorship or authenticity: an enlarged small picture would pass.
- **Handle fee spikes and outages.** Funding, locking and claiming cost 0.08 test XLM for sale A, and 14 the next day, when testnet storage became over 100 times dearer. One claim failed because of it, and the retry was paid. `pnpm sale claim` now [estimates the fee](prototype-c/src/hd/claim-fee.ts) before revealing the key and retries once. If a claim still misses the window after the key is out, the buyer could get both the photo and a refund.
- **Reserve sale numbers.** A stranger who sees a sale number before funding can occupy it, and the seller has to prepare a new offer. See [known limits](CONTRACTS.md#known-limits).

[`legacy/`](legacy/) holds two earlier experiments that play no part in these sales. Keep the full checkout: the circuit imports shared components from `zk/`.

[MIT license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
