# BellRelease · The price of a single pixel

At midnight, freelance photographer Amara captures a rescue on a flooded pier. A news agency wants the shot for the morning edition. They’ve never worked together.

“Send the original and we’ll pay,” says the editor. Amara has heard that before. But would you pay for a photo you’ve only seen as a preview?

BellRelease lets the agency put the fee in escrow before Amara shares the original. Try swapping a single pixel, then take the editor’s seat and decide whether to pay.

**[Play Amara’s story →](https://noegng.github.io/bellrelease/)** · 60 seconds · No wallet required


---

## How it works

A signed email can help the editor check a file. It can’t set aside Amara’s fee or give her a way to claim it if the editor stops replying. BellRelease connects those two parts of the deal.

1. **Funding.** The agency locks the fee in a Stellar smart contract. Both parties can check the amount, signing keys and deadlines before Amara sends the full-resolution photo.
2. **Digital delivery.** Amara shares the file through the agency’s upload portal in the story. The browser computes its SHA-256 digest locally. Amara signs a message binding that digest to the network, contract and deal. The contract records the signed digest and starts the review window. A substituted file won’t match her signature.
3. **Review.** The editor can approve that exact version for immediate payment or contest it to freeze the funds. If the review period expires without a dispute, Amara can claim the fee herself.
4. **Receipt.** The two signatures use different contexts so a delivery signature cannot double as approval. Anyone with the file and the receipt can check both signatures offline.

```mermaid
flowchart LR
  Funded -->|Invalid signature| Funded
  Funded -->|Signed delivery| Delivered
  Delivered -->|Agency accepts| Released
  Delivered -->|Agency contests| Disputed
  Delivered -->|Amara claims after review| Released
  Disputed -->|Agency accepts| Released
```

Stellar Protocol 30 introduced native ML-DSA-65 verification through CAP-87. The [Soroban contract](contracts/bellrelease/src/lib.rs) checks these post-quantum signatures directly. A relayer can sign the transaction envelope with Ed25519 and pay the network fee, but cannot approve a delivery on the agency’s behalf. The [receipt verifier](scripts/lib/pq-core.ts) reconstructs the same signed message.

## Testnet evidence

Amara’s story is fictional. **Every transaction below was signed and recorded on Stellar testnet**, including the failed delivery. The first four rows follow the same deal. The last two show a dispute and a software delivery on separate deals.

| Event | Stellar Expert |
|---|---|
| Agency locks 100 test XLM | [`ab3a0557…86dffc`](https://stellar.expert/explorer/testnet/tx/ab3a055728b890532e4f2eb599d8e35d34816175ee907babced47e920f86dffc) |
| Retouched photo rejected | [`faba7603…420dfe`](https://stellar.expert/explorer/testnet/tx/faba7603ec9a99eddd0a14aff40923a3c47fbb06e5105df6fc68bd9a32420dfe) |
| Original accepted | [`ea861fe1…810823`](https://stellar.expert/explorer/testnet/tx/ea861fe1807f3b04a98a9d73420d9868af6a01dc8a8e73e87ed28202fa810823) |
| Amara receives 100 test XLM | [`1943f4ab…b1dd27`](https://stellar.expert/explorer/testnet/tx/1943f4aba77f83e9bc70bc4d00aebf8610f5e4203fbd084b8e2747051db1dd27) |
| Agency contests a separate delivery | [`2266c7b5…59bc69`](https://stellar.expert/explorer/testnet/tx/2266c7b5cd9a5c16b123b9f4b5fb1b24374b135af6e1ca8d8243aa0d5d59bc69) |
| Developer delivers the deployed Wasm file | [`7b7dc9ee…cbde05`](https://stellar.expert/explorer/testnet/tx/7b7dc9eec48a00d604a40fcf9b4a490e7bf96b893c3d97f0f190eb37d7cbde05) |

**Check the refusal.** [Horizon’s transaction record](https://horizon-testnet.stellar.org/transactions/faba7603ec9a99eddd0a14aff40923a3c47fbb06e5105df6fc68bd9a32420dfe) shows `successful: false` at ledger 6356806. RPC diagnostics returned `Error(Crypto, InvalidInput)` on 20 December 2026 UTC. The original passed in the next ledger and payment followed at ledger 6356808.

**What happens when you click?** The comic sends your edit’s digest to a live, read-only simulation. It creates no transaction. The “Recorded refusal” button opens the signed example above. The [setup script](scripts/setup-and-demo.ts) creates a separate funded deal for these simulations. If that deal has already been delivered, the comic checks the signature against the paid deal instead.

[Contract on Stellar Expert](https://stellar.expert/explorer/testnet/contract/CDB32GNHCKZSO5RXDJ3LWI4O7E5SXVSMCOQF5G4QHRLMAZVGUF5LBEQO) · [Deployment details](deployments/testnet.json) · [Transaction hashes and signatures](deployments/testnet-proof.json)

## Preview proof

Can the editor check the preview before receiving the original? In **See the proof → 4**, replay four examples against an [independent Soroban verifier](https://stellar.expert/explorer/testnet/contract/CBJ4QNT5CXGZVQAK7WIHJHOIFZC73EWGRHLBE7TTVPMX4ZRNWWH2B7WA). Each transaction succeeded. The boolean returned by the contract tells you whether the proof passed.

| Recorded input | Verifier result |
|---|---|
| Original and preview | [`true`](https://stellar.expert/explorer/testnet/tx/f25e3ce6bafd0336e0d5521f7e45e61d280204fde867071e0fd46344d1934656) |
| Rescuer erased | [`false`](https://stellar.expert/explorer/testnet/tx/6d5d9f261a1b3456ef3d09709ded041c922e10c72370b6ff3715313fea88706e) |
| Preview enlarged back to full size | [`false`](https://stellar.expert/explorer/testnet/tx/99492092c58cee2c8af630131ce129a02429709672e8a11d420b4eaebd2099d9) |
| Modified proof | [`false`](https://stellar.expert/explorer/testnet/tx/f5c8ef23e9a6145663eca7fda0048fd99c5f2543b344f047631317a0181efc86) |

The [Circom circuit](zk/circuits/resize_2x2_bound_lib.circom) averages every 2 × 2 block of the 128 × 72 RGB image, rounding down per channel. A single Groth16 proof binds the full image and the 64 × 36 preview to two Poseidon commitments. The [fixed-key verifier](zk/contract/src/lib.rs) receives no pixels. The sample photo itself is public.

The [proof](zk/proof.json), [public inputs](zk/public.json), [verification key](zk/vkey.json) and [testnet record](zk/testnet_deployment.json) are included. One local proving run took 6.19 seconds and about 5.3 GB of peak memory, excluding setup. The browser replays the proof. A single participant performed phase two of the setup for this testnet experiment.

This checks consistency with the committed pixels. It cannot certify camera provenance or rule out an image enlarged before commitment. The escrow signs a PNG digest separately. It does not enforce this proof, encrypt the photo or exchange a decryption key for payment.

## How to run

With Node.js 22.12+ and pnpm, run the ten verification checks without a wallet, secrets or environment variables.

```bash
git clone https://github.com/noegng/bellrelease.git
cd bellrelease
pnpm install --frozen-lockfile
pnpm verify
```

The checks cover the sample files, signatures, contract state, payment, rejection paths, dispute and Wasm delivery. Testnet resets can invalidate these records, and RPC diagnostics expire.

| Task | Command |
|---|---|
| Replay the four preview checks | `pnpm verify:preview` |
| Test the independent verifier | `cargo test --manifest-path zk/contract/Cargo.toml` |
| Start the comic locally | `pnpm --dir web install && pnpm web:dev` |
| Run TypeScript tests | `pnpm test` |
| Run contract tests | `cargo test` |

## Scope and limits

- The upload portal is part of the story. File transfer happens outside Stellar. The contract cannot confirm that the editor received or opened the file.
- A valid receipt identifies the signed file. It cannot detect deepfakes, establish authorship or judge the quality of the work.
- There is no independent arbitrator. A disputed deal stays frozen until the agency signs a release.
- This prototype uses test XLM. No newsroom trial has been documented.

## License

[MIT](LICENSE)
