# BellRelease · Hold the front page

Amara has the only photo of tonight’s rescue. The paper wants the original before it pays. Would you send it?

BellRelease lets a photo editor verify what’s inside an encrypted file before locking the fee on Stellar. The photographer can then collect payment without handing the key to a middleman.

**[Play both sides of the sale](https://noegng.github.io/bellrelease/)** · No wallet required

Choose **Deliver & get paid**. Watch Amara receive 25 test XLM and see her photo on the front page. The rescue illustrates a Full HD testnet sale using NASA’s photograph of Buzz Aldrin (AS11-40-5903). Your clicks never send a transaction.

**On the buyer’s device**, the buyer software checks 225 proofs linking the preview to the encrypted photo. **On Stellar testnet**, Soroban holds the fee against the offer digest and pays when the seller reveals the release secret. Only the buyer can decrypt the photo. The story replays the sale.

## Check the sale

[Open the proof page](https://noegng.github.io/bellrelease/#proof) and select **Verify the 25 test XLM payment**, then **Compare with Sale B’s refund**. Compare two outcomes on the [same Soroban contract](https://stellar.expert/explorer/testnet/contract/CCJ55VOIBLJ5SBNGNFNWVSTD3IYXNUNSLRS4QLTCFW5EP7NVBQWFIUTQ).

| Stellar testnet record | What happened |
|---|---|
| Sale A · [Funding](https://stellar.expert/explorer/testnet/tx/f49f1ea43098f44ff1d05c224799a97e2847a8d88cef5b1ff3c25d17821171db) | The buyer checked 225 proofs locally and locked 25 test XLM. |
| Sale A · [Refund pause](https://stellar.expert/explorer/testnet/tx/75666f52d3e340f395d5fd5eae9b018c0b5275c5d43d6a71d3a3cb455c155851) | Amara opened a 720-ledger claim window before revealing the secret. |
| Sale A · [Payment](https://stellar.expert/explorer/testnet/tx/93f3a43213e9d7e396fdabe5d2e7f7e8e5473a41bb0af214c9f22d722e429ebe) | Amara was paid before the deadline. The buyer recovered every RGB pixel locally. |
| Sale B · [Refund](https://stellar.expert/explorer/testnet/tx/96ebc43579cc0fcce87d46aea354ff90441f54997a86705ca5e18b8c4da74086) | A different sale expired without a claim. The buyer recovered the funds. |

The refused refund shown during sale A was a read-only simulation. The refund in sale B was a recorded transaction.

## How it works

1. **Check the preview.** The photographer sends the encrypted photo, a preview and a [zero-knowledge proof](prototype-c/circuits/zkcp_tile_lib.circom). The proof links the preview to the pixels in the encrypted file and binds the sale to the buyer’s public key.
2. **Lock the fee.** The [Soroban contract](prototype-c/contract-hd/src/lib.rs) binds the payment to the exact offer the buyer checked.
3. **Deliver and collect.** After the refund pause is confirmed, the photographer claims payment. The transaction reveals a secret. The buyer combines it with their private key to decrypt the photo locally.

## Run the verifier

With Node.js 24, pnpm and internet access, run the [read-only checks](prototype-c/scripts/hd-verify-testnet.ts) without a wallet, credentials or environment variables.

```sh
git clone https://github.com/noegng/bellrelease.git
cd bellrelease/prototype-c
pnpm install --frozen-lockfile
pnpm hd:verify
```

Expected result on the recorded deployment: **28/28 checks pass** from a fresh clone. A local HD contract Wasm adds a 29th check comparing its hash with the deployed code. Testnet resets can invalidate the records. See the [reproduction guide](prototype-c/README.md) for local tests and proof generation.

## Full HD on Stellar testnet

The current implementation lives in [prototype-c](prototype-c/README.md) · [buyer verification](prototype-c/src/hd/buyer.ts) · [escrow](prototype-c/contract-hd/src/lib.rs) · [sale records](prototype-c/deployments/hd-testnet.json). The [128 × 72 prototype](prototype-c/RAPPORT.md) used a separate contract and verified a single proof on chain.

The [Soroban escrow](prototype-c/contract-hd) settled a 1920 × 1080 sale. The buyer checked 225 proofs locally before signing. Soroban binds the payment to the offer digest and release secret. The buyer used the published secret and its private key to recover all 6,220,800 RGB bytes exactly.

Run `pnpm hd:verify` from `prototype-c` to check the published offer, [payment](https://stellar.expert/explorer/testnet/tx/93f3a43213e9d7e396fdabe5d2e7f7e8e5473a41bb0af214c9f22d722e429ebe) and [separate refund](https://stellar.expert/explorer/testnet/tx/96ebc43579cc0fcce87d46aea354ff90441f54997a86705ca5e18b8c4da74086). Only the buyer can repeat the decryption.

## Next steps

- **Shorten preparation time.** On the same photo, the native prover reduced generation from 28 min 34 s to 12 min 41 s in a local benchmark. [Measurements and reproduction](prototype-c/RAPPORT-HD.md)
- **Protect payment during outages.** Test recovery when a claim stalls. If the secret becomes visible and payment misses the claim window, the buyer could receive both the photo and a refund.
- **Share the setup across participants.** Run a multi-party Groth16 ceremony with independent contributors. The current setup used one local contribution.

The proof checks that the preview matches the image. Authorship and the events pictured require separate verification. [Full HD report](prototype-c/RAPPORT-HD.md)

[MIT license](LICENSE)
