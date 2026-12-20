# BellRelease — pay for the exact photo delivered

Amara is a freelance photographer. A news agency has reserved her fee. What happens if an editor changes the file before delivery? BellRelease checks the photographer’s signature on the submitted bytes before accepting delivery. The agency can approve the same file or dispute it.

**[Retouch the photo](https://noegng.github.io/bellrelease/#scene-4)** and try to deliver it. Expect **Delivery refused**. [See the failed transaction](https://stellar.expert/explorer/testnet/tx/faba7603ec9a99eddd0a14aff40923a3c47fbb06e5105df6fc68bd9a32420dfe) and [Amara’s payout](https://stellar.expert/explorer/testnet/tx/1943f4aba77f83e9bc70bc4d00aebf8610f5e4203fbd084b8e2747051db1dd27). No wallet required. The story is fictional and the funds are test XLM. No newsroom trial has been documented.

## Testnet evidence

The comic simulates your edit live. **Recorded refusal** links to a separate signed transaction for [this retouched PNG](fixtures/amara-retouched.png). Compare it with [the original](fixtures/amara-original.png). Only the recorded example has a transaction hash.

| Action | Result | Verify |
|---|---|---|
| Agency funds deal A | 100 test XLM reserved | [Explorer](https://stellar.expert/explorer/testnet/tx/ab3a055728b890532e4f2eb599d8e35d34816175ee907babced47e920f86dffc) · [Horizon](https://horizon-testnet.stellar.org/transactions/ab3a055728b890532e4f2eb599d8e35d34816175ee907babced47e920f86dffc) |
| Deliver edited PNG using the original signature | Failed · ledger 6356806 | [Explorer](https://stellar.expert/explorer/testnet/tx/faba7603ec9a99eddd0a14aff40923a3c47fbb06e5105df6fc68bd9a32420dfe) · [Horizon](https://horizon-testnet.stellar.org/transactions/faba7603ec9a99eddd0a14aff40923a3c47fbb06e5105df6fc68bd9a32420dfe) |
| Deliver the original | Accepted · ledger 6356807 | [Explorer](https://stellar.expert/explorer/testnet/tx/ea861fe1807f3b04a98a9d73420d9868af6a01dc8a8e73e87ed28202fa810823) · [Horizon](https://horizon-testnet.stellar.org/transactions/ea861fe1807f3b04a98a9d73420d9868af6a01dc8a8e73e87ed28202fa810823) |
| Agency approves | Payment released · ledger 6356808 | [Explorer](https://stellar.expert/explorer/testnet/tx/1943f4aba77f83e9bc70bc4d00aebf8610f5e4203fbd084b8e2747051db1dd27) · [Horizon](https://horizon-testnet.stellar.org/transactions/1943f4aba77f83e9bc70bc4d00aebf8610f5e4203fbd084b8e2747051db1dd27) |
| Contest a separate deal B | Disputed, claim blocked | [Explorer](https://stellar.expert/explorer/testnet/tx/2266c7b5cd9a5c16b123b9f4b5fb1b24374b135af6e1ca8d8243aa0d5d59bc69) · [Horizon](https://horizon-testnet.stellar.org/transactions/2266c7b5cd9a5c16b123b9f4b5fb1b24374b135af6e1ca8d8243aa0d5d59bc69) |
| Deliver the deployed Wasm on deal D | Contract file matched | [Explorer](https://stellar.expert/explorer/testnet/tx/7b7dc9eec48a00d604a40fcf9b4a490e7bf96b893c3d97f0f190eb37d7cbde05) · [Horizon](https://horizon-testnet.stellar.org/transactions/7b7dc9eec48a00d604a40fcf9b4a490e7bf96b893c3d97f0f190eb37d7cbde05) |

Horizon reports `successful: false` for the retouch. On 2026-12-20 UTC, RPC `getTransaction` diagnostics showed `Error(Crypto, InvalidInput)`. An explorer may show only the status. RPC diagnostics expire. [Deployment](deployments/testnet.json) · [Full proof](deployments/testnet-proof.json) · [Contract](https://stellar.expert/explorer/testnet/contract/CDB32GNHCKZSO5RXDJ3LWI4O7E5SXVSMCOQF5G4QHRLMAZVGUF5LBEQO) · [Live verifier](https://noegng.github.io/bellrelease/#proof).

## How it works

```mermaid
flowchart LR
  Funded -->|invalid signature| Funded
  Funded -->|signed delivery| Delivered
  Delivered -->|agency accepts| Released
  Delivered -->|agency contests| Disputed
```

- [Soroban escrow](contracts/bellrelease/src/lib.rs) uses Protocol 30 CAP-87 to check ML-DSA-65 signatures. Delivery and acceptance use separate contexts. The agency’s signature lets a relayer submit release. The contract also supports a claim after the review window.
- [Receipt verification](scripts/lib/pq-core.ts) binds the file digest to a deal and contract. The [setup script](scripts/setup-and-demo.ts) also leaves deal C funded for simulations. If it has been delivered, the comic can fall back to signature verification.
- A match proves which bytes were signed. It cannot establish authorship, detect deepfakes or assess editorial quality.

## How to run

```bash
git clone https://github.com/noegng/bellrelease.git && cd bellrelease
pnpm install --frozen-lockfile
pnpm verify
```

Use Node 22.12+ and pnpm. No secrets or environment variables required. The ten checks cover fixtures, signatures, contract state, payment, rejection paths, dispute and Wasm delivery. For the comic run `pnpm --dir web install && pnpm web:dev`. Run `pnpm test` and `cargo test` for the TypeScript and Rust suites. Testnet resets can invalidate these links.

## Honest limits

- **Ed25519 still pays the fees.** Every Stellar transaction needs a source account that signs the envelope. The contract never calls `require_auth` on `release`, so the payout decision rests on ML-DSA-65 alone.
- **No arbitrator in V1.** A `Disputed` deal stays frozen until the funder signs `release`. A third-party ML-DSA arbitrator is future work.
- **File integrity.** BellRelease proves which bytecode was paid for and deployed. It does not prove that the code is correct or audited.
- **Testnet only.** No mainnet deployment and no real funds.

## License

MIT — see [`LICENSE`](LICENSE).
