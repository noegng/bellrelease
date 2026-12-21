# BellRelease · Hold the front page

Amara has the only photo of tonight’s rescue. The paper wants the original before it pays. Would you send it?

BellRelease lets a photo editor verify what’s inside an encrypted file before locking the fee on Stellar. The photographer can then collect payment without handing the key to a middleman.

**[Play both sides of the sale](https://noegng.github.io/bellrelease/)** · No wallet required

Choose **Deliver & get paid**. Watch Amara receive 25 test XLM and see her photo on the front page. The comic replays a recorded sale. Your clicks never send a transaction.

## Check the sale

[Open the proof page](https://noegng.github.io/bellrelease/#proof) and select **Verify the 25 test XLM payment**, then **Compare with Sale B’s refund**. Compare two outcomes on the [same Soroban contract](https://stellar.expert/explorer/testnet/contract/CBEUD6Y4TLFGFX7ZW4LQG4YAT5C52CTKCJ3NKOYITUZCDYRS76EF3KC6).

| Stellar testnet record | What happened |
|---|---|
| Sale A · [Funding](https://stellar.expert/explorer/testnet/tx/65ac17dae99c3f6432313f9761a66522b5b33b83f2f04a987f983e7b477714a9) | The contract verified the proof and locked 25 test XLM. |
| Sale A · [Refund pause](https://stellar.expert/explorer/testnet/tx/e92154cefc4b94bcf487d98515d4628e65e0061043e389872a05448db227ed93) | Amara opened a 720-ledger claim window before revealing the secret. |
| Sale A · [Payment](https://stellar.expert/explorer/testnet/tx/bccc97f372d419b21f87251237031e538177bfc7bba711854d717b16d078ec16) | Amara was paid two ledgers after the original deadline. The buyer reconstructed the PNG byte for byte locally. |
| Sale B · [Refund](https://stellar.expert/explorer/testnet/tx/816a0f097d4ba3cefa9d28d4fbc2177fbe9b1173c1623ec8c654ff0cec4d09b3) | A different sale expired without a claim. The buyer recovered the funds. |

The refused refund shown during sale A was a read-only simulation. The refund in sale B was a recorded transaction.

## How it works

1. **Check the preview.** The photographer sends the encrypted photo, a preview and a [zero-knowledge proof](prototype-c/circuits/zkcp_photo_lib.circom). The proof links the preview to the pixels in the encrypted file and binds the sale to the buyer’s public key.
2. **Lock the fee.** The [Soroban contract](prototype-c/contract/src/lib.rs) verifies the Groth16 proof before accepting funds.
3. **Deliver and collect.** After the refund pause is confirmed, the photographer claims payment. The transaction reveals a secret. The buyer combines it with their private key to decrypt the photo locally.

## Run the verifier

With Node.js 24, pnpm and internet access, run the [read-only checks](prototype-c/scripts/verify-testnet.ts) without a wallet, credentials or environment variables.

```sh
git clone https://github.com/noegng/bellrelease.git
cd bellrelease/prototype-c
pnpm install --frozen-lockfile
pnpm testnet:verify
```

Expected result on the recorded deployment: **43/43 checks pass**. Testnet resets can invalidate the records. See the [reproduction guide](prototype-c/README.md) for local tests and proof generation.

## Full HD on Stellar testnet

A separate [Soroban escrow](prototype-c/contract-hd) settled a 1920 × 1080 sale. The buyer checked 225 proofs locally before signing. Soroban binds the payment to the offer digest and release secret. The buyer used the published secret and its private key to recover all 6,220,800 RGB bytes exactly.

Run `pnpm hd:verify` from `prototype-c` to check the published offer, [payment](https://stellar.expert/explorer/testnet/tx/93f3a43213e9d7e396fdabe5d2e7f7e8e5473a41bb0af214c9f22d722e429ebe) and [separate refund](https://stellar.expert/explorer/testnet/tx/96ebc43579cc0fcce87d46aea354ff90441f54997a86705ca5e18b8c4da74086). Only the buyer can repeat the decryption.

## Next steps

- **Shorten preparation time.** On the same photo, the native prover reduced generation from 28 min 34 s to 12 min 41 s in a local benchmark. [Measurements and reproduction](prototype-c/RAPPORT-HD.md)
- **Protect payment during outages.** Test recovery when a claim stalls. If the secret becomes visible and payment misses the claim window, the buyer could receive both the photo and a refund.
- **Share the setup across participants.** Run a multi-party Groth16 ceremony with independent contributors. The current setup used one local contribution.

The proof checks that the preview matches the image. Authorship and the events pictured require separate verification. [Technical report](prototype-c/RAPPORT.md)

[MIT license](LICENSE)
