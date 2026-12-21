# BellRelease · Hold the front page

Dawn edition. The front page of the *Harbour Post* is set, except for a blank hole where the photo should be. Freelance photographer Amara has the only shot of the night’s pier rescue. The agency has the money. Neither wants to send first.

In this 60-second comic you play both sides: as the agency, check that Amara’s encrypted file holds the photo behind her preview, then lock the price; as Amara, deliver the photo and get paid while BellRelease temporarily blocks refunds before revealing the key. The Stellar transaction pays Amara and reveals the secret the agency needs to unlock the photo locally.

**[Play “Hold the front page” →](https://noegng.github.io/bellrelease/)** · 60 seconds · No wallet required

---

## What the comic replays

Every move replays **sale A of [prototype C](prototype-c/README.md)**, run on Stellar testnet (Protocol 30) on 21 December 2026, with no custodian:

| Comic | Testnet record |
|---|---|
| The agency checks the proof and locks 25 test XLM; the contract verifies the Groth16 proof before taking the money | [`65ac17da…14a9`](https://stellar.expert/explorer/testnet/tx/65ac17dae99c3f6432313f9761a66522b5b33b83f2f04a987f983e7b477714a9) · ledger 6366388 |
| Amara reserves the payment, no secret sent; refunds pause until ledger 6367110 | [`e92154ce…ed93`](https://stellar.expert/explorer/testnet/tx/e92154cefc4b94bcf487d98515d4628e65e0061043e389872a05448db227ed93) · ledger 6366390 |
| The original deadline (ledger 6366525) passes; a refund is refused | Simulation only, `ClaimWindowOpen` at ledger 6366526 |
| Amara releases the key: she is paid and the agency rebuilds the exact PNG | [`bccc97f3…ec16`](https://stellar.expert/explorer/testnet/tx/bccc97f372d419b21f87251237031e538177bfc7bba711854d717b16d078ec16) · ledger 6366527 |

Sale B is kept apart: never reserved, it was [refunded](https://stellar.expert/explorer/testnet/tx/816a0f097d4ba3cefa9d28d4fbc2177fbe9b1173c1623ec8c654ff0cec4d09b3) after its deadline and its key never left the seller’s process. The page’s **See the proof → 1** re-reads these transactions from Horizon; `pnpm --dir prototype-c testnet:verify` re-checks the contract, terms and proofs from a clone.

**Limits.** The reservation opens a finite window (720 ledgers, about an hour): if no payment is included before it ends, the key is public and the agency can still be refunded. The circuit’s trusted setup has a single local contribution. Confidentiality is classical (Groth16 on BN254, Baby Jubjub), not post-quantum. Details: [prototype-c/RAPPORT.md](prototype-c/RAPPORT.md) (French).

The sections below document earlier, separate experiments on other contracts.

## Signed-delivery escrow (earlier version)

A signed email can help the editor check a file. It can’t set aside Amara’s fee or give her a way to claim it if the editor stops replying. BellRelease connects those two parts of the deal.

1. **Funding.** The agency locks the fee in a Stellar smart contract. Both parties can check the amount, signing keys and deadlines before Amara sends the full-resolution photo.
2. **Digital delivery.** Amara shares the file through an upload portal. The browser computes its SHA-256 digest locally. Amara signs a message binding that digest to the network, contract and deal. The contract records the signed digest and starts the review window. A substituted file won’t match her signature.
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

**What happens when you click?** The comic itself sends nothing: its stamps only read Horizon. In **See the proof → 3**, the file checker sends your file’s digest to a live, read-only simulation against the paid deal. The [setup script](scripts/setup-and-demo.ts) created a separate funded deal for delivery simulations.

[Contract on Stellar Expert](https://stellar.expert/explorer/testnet/contract/CDB32GNHCKZSO5RXDJ3LWI4O7E5SXVSMCOQF5G4QHRLMAZVGUF5LBEQO) · [Deployment details](deployments/testnet.json) · [Transaction hashes and signatures](deployments/testnet-proof.json)

## Preview proof

Can the editor check the preview before receiving the original? In **See the proof → 5**, replay four examples against an [independent Soroban verifier](https://stellar.expert/explorer/testnet/contract/CBJ4QNT5CXGZVQAK7WIHJHOIFZC73EWGRHLBE7TTVPMX4ZRNWWH2B7WA). Each transaction succeeded. The boolean returned by the contract tells you whether the proof passed.

| Recorded input | Verifier result |
|---|---|
| Original and preview | [`true`](https://stellar.expert/explorer/testnet/tx/f25e3ce6bafd0336e0d5521f7e45e61d280204fde867071e0fd46344d1934656) |
| Rescuer erased | [`false`](https://stellar.expert/explorer/testnet/tx/6d5d9f261a1b3456ef3d09709ded041c922e10c72370b6ff3715313fea88706e) |
| Preview enlarged back to full size | [`false`](https://stellar.expert/explorer/testnet/tx/99492092c58cee2c8af630131ce129a02429709672e8a11d420b4eaebd2099d9) |
| Modified proof | [`false`](https://stellar.expert/explorer/testnet/tx/f5c8ef23e9a6145663eca7fda0048fd99c5f2543b344f047631317a0181efc86) |

The [Circom circuit](zk/circuits/resize_2x2_bound_lib.circom) averages every 2 × 2 block of the 128 × 72 RGB image, rounding down per channel. A single Groth16 proof binds the full image and the 64 × 36 preview to two Poseidon commitments. The [fixed-key verifier](zk/contract/src/lib.rs) receives no pixels. The sample photo itself is public.

The [proof](zk/proof.json), [public inputs](zk/public.json), [verification key](zk/vkey.json) and [testnet record](zk/testnet_deployment.json) are included. One local proving run took 6.19 seconds and about 5.3 GB of peak memory, excluding setup. The browser replays the proof. A single participant performed phase two of the setup for this testnet experiment.

This checks consistency with the committed pixels. It cannot certify camera provenance or rule out an image enlarged before commitment. The escrow signs a PNG digest separately. It does not enforce this proof, encrypt the photo or exchange a decryption key for payment.

## Encrypted delivery

**What if the editor takes the original and refuses to pay?** In **See the proof → 6**, check a separate testnet sale where the agency can download encrypted bytes before paying. This path relies on a trusted custodian; prototype C, replayed by the comic, removes it.

1. Amara encrypts the PNG with AES-256-GCM. The [delivery contract](delivery/src/lib.rs) calls the preview verifier and records the image commitments, file hashes, buyer and recipient key fingerprint.
2. A trusted [custodian](delivery/src/custodian.ts) checks the file against the demo reference, holds the buyer’s encrypted key envelope off-chain and records a salted commitment. The agency must obtain and check the ciphertext before paying.
3. **Payment and the right to collect the key are atomic.** The same Soroban transaction transfers the fee to Amara and grants the buyer that right. A failed transfer grants nothing.
4. After confirming settlement and entitlement, the custodian hands over the ML-KEM-768 wrapped key. The buyer decrypts the photo locally.

| Recorded action | Testnet ledger |
|---|---|
| Verify the preview and open the sale | [6365273](https://stellar.expert/explorer/testnet/tx/24562bd051a5ab709b283cbd1970080f613d350d0a0ccef0d293357d25d9ce3e) |
| Custodian confirms custody | [6365274](https://stellar.expert/explorer/testnet/tx/c89df8a79dde5013176dcdd492ee996bce54955d0e2e2357e3548881795cc963) |
| Different buyer rejected | [6365275](https://stellar.expert/explorer/testnet/tx/13015714007662574e7c43075d8ffa700461ea42acf106c7a7f20a6c231cd0fd) |
| 25 test XLM paid and key right granted | [6365276](https://stellar.expert/explorer/testnet/tx/24e67aba096a3fa91fcc91487bb04b004f6609010a99f78180ad3bc329a56459) |
| Insufficient balance, no key right | [6365280](https://stellar.expert/explorer/testnet/tx/b9b60fa44324020faf5ffc800554d04b9e36e93852139d074d2d3fce60f9f618) |
| Cancelled before payment, no key right | [6365283](https://stellar.expert/explorer/testnet/tx/3262bb992e9db2e189d99ede04db88aad48fc56d8a7704fee1783f1abfa10aa4) |

**Trust boundary.** Actual key delivery happens after settlement. The custodian can see the file and must keep the key private and remain available. No live custody service is hosted. The test used separate roles in one local process with disposable keys. The public checker reads ledger state and the CLI also runs a fresh local encryption round trip. Neither recovers the historical secret. The sample photo itself is public.

[Public receipt](delivery/receipt.json) · [Contract](https://stellar.expert/explorer/testnet/contract/CBYBSG2FZKHHPLGVOIREHS3BIJONII2SPJGTKXBVSDNFXD5B5JBCHRSM) · [Implementation and replay instructions](delivery/README.md)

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
| Verify encrypted delivery and retry the local round trip | `pnpm verify:delivery` |
| Test the delivery contract | `cargo test --manifest-path delivery/Cargo.toml` |
| Replay the four preview checks | `pnpm verify:preview` |
| Test the independent verifier | `cargo test --manifest-path zk/contract/Cargo.toml` |
| Start the comic locally | `pnpm --dir web install && pnpm web:dev` |
| Run TypeScript tests | `pnpm test` |
| Run contract tests | `cargo test` |

## Scope and limits of the signed-delivery escrow

- File transfer happens outside Stellar. The contract cannot confirm that the editor received or opened the file.
- A valid receipt identifies the signed file. It cannot detect deepfakes, establish authorship or judge the quality of the work.
- There is no independent arbitrator. A disputed deal stays frozen until the agency signs a release.
- This prototype uses test XLM. No newsroom trial has been documented.

## License

[MIT](LICENSE)
