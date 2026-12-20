# BellRelease — pay an SCF milestone only for the exact Soroban Wasm that shipped

**Live on Stellar testnet: [noegng.github.io/bellrelease](https://noegng.github.io/bellrelease/)** · Stellar Hacks · Full Orbit (Dec 2026, Protocol 30 "Bell")

BellRelease escrows a grant milestone against `sha256(contract.wasm)`. The payout happens only when two ML-DSA-65 signatures over that hash pass the native CAP-87 `ml_dsa_65_verify` host function. No Ed25519 signature authorizes it. In the recorded testnet deal, the deliverable is the BellRelease contract itself: the hash the funder paid for is the `wasm_hash` of the deployed contract.

## For judges, 60 seconds

1. **Open the [live page](https://noegng.github.io/bellrelease/) and press _Start Live Walkthrough_.** The page generates two throwaway accounts and two ML-DSA-65 keypairs in your tab, then sends real testnet transactions. No wallet is needed.
2. **Fund, then deliver with _Alter 1 byte of Wasm_ ticked.** The transaction fails in simulation inside CAP-87 (`Error(Crypto, InvalidInput)`). Untick the box and deliver the real Wasm.
3. **Press _Sign ML-DSA-65 Accept & Pay +100 XLM_.** The contract balance goes to 0 and the studio gets +100 XLM. Alternatively, press _Contest_: the deal moves to `Disputed`, and `claim()` stays blocked.

Below the walkthrough, paste any contract ID to check its on-chain `wasm_hash` against the paid deal. You can also download the portable receipt and run the 8 checks of `pnpm verify` live.

## The problem, as a story

An SCF team finishes a milestone and deploys `v1.2` of its Soroban contract. The funder pays the team. Six weeks later, nobody can prove which bytecode the money paid for. The deployed contract may come from another build. The review may also have covered a different file. Off-chain timestamps cannot hold funds. Before Protocol 30, a contract could not check a post-quantum signature.

BellRelease ties the payment to the bytes:

- **ML-DSA-65 alone authorizes payout, without `require_auth`.** `release(deal_id, wasm_hash, sig)` checks the funder's FIPS 204 acceptance (`bellrelease:accept:v1`) over `network_id ‖ contract_id ‖ deal_id ‖ wasm_hash`. In the walkthrough, the studio submits the payout and the funder's Ed25519 key signs nothing.
- **The receipt can be checked offline with any FIPS 204 library.** The JSON holds the network, contract, deal, `wasm_hash`, 128-byte message, both public keys (1,952 B) and both signatures (3,309 B). `ml_dsa65.verify(sig, message, pk, { context })` checks it without Stellar.
- **`contest()` deters both sides.** Within the review window, the funder can sign `bellrelease:reject:v1` and freeze the escrow in `Disputed`. After that, `claim()` and `refund()` fail; only the funder's own ML-DSA-65 `release` can unfreeze it. A fake delivery earns nothing, and a bad-faith contest does not return the money.

| Step on testnet (Protocol 30) | Result |
|---|---|
| `create_deal` (100 XLM + 2 ML-DSA-65 public keys) | `Funded` · [`3ed35e…b2b4`](https://stellar.expert/explorer/testnet/tx/3ed35eaa297ae8ea714150ad06bd2aa22255bb3a990180edd3160685d5f8b2b4) |
| `deliver` with `shipped-contract-tampered.wasm` (1 byte changed) | **Blocked in CAP-87** (`Error(Crypto, InvalidInput)`); funds untouched |
| `deliver` with `shipped-contract.wasm` + studio sig (`deliver:v1`) | `Delivered` · [`43037b…365e`](https://stellar.expert/explorer/testnet/tx/43037b8dc6b01210f5767a2c80dc9ec0d6a46a4b006e97551ddfd2f9591b365e) |
| `release` + funder sig (`accept:v1`) | **+100 XLM to the studio** (10000 → 10100), `Released` · [`39e951…f9ab`](https://stellar.expert/explorer/testnet/tx/39e9512c9f2f4ea0a5867485838184de3be6bcd605bb89887eb461fe9d40f9ab) |
| Replay `release` | Blocked (`Error(Contract, #6) InvalidState`) |
| `contest` on a second deal (`reject:v1`) | `Disputed` · [`3ee465…7225`](https://stellar.expert/explorer/testnet/tx/3ee465aee7236521933e96218b4a1a3214f6dcfe191cb0a7e519dd2aea497225); `claim()` blocked (`#6`) |
| Funder silent after valid delivery | Permissionless `claim()` pays the studio after `review_deadline` (`cargo test`) |
| Studio misses `delivery_deadline` | Permissionless `refund()` returns the funds (`cargo test`) |

```mermaid
flowchart LR
  Funder["SCF wallet"] -->|"create_deal: 100 XLM, wasm_hash pinned by 2 ML-DSA-65 pks"| Escrow["BellRelease (Soroban P30)"]
  Tampered["Wasm with 1 byte altered"] -->|"deliver"| Blocked["BLOCKED in CAP-87"]
  Studio["Studio (deliver:v1)"] -->|"deliver(wasm_hash, sig)"| Escrow
  Accept["Funder ML-DSA-65 (accept:v1)"] -->|"release, no require_auth"| Payout["+100 XLM to studio"]
  Reject["Funder ML-DSA-65 (reject:v1)"] -->|"contest"| Disputed["Disputed: claim and refund blocked"]
  Escrow -.->|"same bytes"| Deployed["Deployed contract wasm_hash"]
```

## Verify in one command, without keys

```bash
git clone https://github.com/noegng/bellrelease.git && cd bellrelease
pnpm install
pnpm verify
```

`pnpm verify` runs 8 checks against Horizon and Soroban RPC:

1. `deployments/*.json` contain no `S…` seed and no ML-DSA secret key.
2. `fixtures/shipped-contract.wasm` and `shipped-contract-tampered.wasm` differ by exactly 1 byte. Both SHA-256 digests match the proof. The portable receipt verifies offline with both signatures.
3. `get_deal` returns `Released`. Its `delivered_hash` equals the deployed contract's `wasm_hash`, and the receipt is bound to that contract ID.
4. The `release` transaction is confirmed on Horizon, and the seller gained exactly +100 XLM.
5. `verify_delivery(deal_id, sha256(shipped Wasm))` passes CAP-87.
6. `verify_delivery(deal_id, sha256(tampered Wasm))` fails inside CAP-87 (`Error(Crypto, InvalidInput)`).
7. A replayed `release` fails with `Error(Contract, #6)`.
8. The contested deal is `Disputed (5)`, and `claim()` fails with `#6`.

```bash
cargo test                              # 20 contract tests with real ML-DSA-65 keys and signatures
pnpm test                               # 9 TypeScript tests: FIPS 204, canonical message, receipt, leak scan, fixtures
pnpm --dir web install && pnpm web:dev  # the live page
pnpm demo:setup                         # redeploy shipped-contract.wasm on testnet and rerun the full scenario
```

## Testnet evidence (deployed 2026-12-20)

| Artifact | Value |
|---|---|
| BellRelease contract | [`CCA26M…IZ56`](https://stellar.expert/explorer/testnet/contract/CCA26MC4JLDK22266C5EZZTE3QW35CNAZSVWJRYEP2WQPBVUFGJ3IZ56) |
| Deployed `wasm_hash` = paid `file_hash` | `35ab5a01c04d347962db4ad57c2b87c6bbe0215b946d3412ad79eb31b9cf44cf` |
| Tampered Wasm hash (rejected) | `bb83022af8e1b5d9472f69b1dbf096912a9fe31c25868c89d2e59b6f03f9ca48` |
| `deal_id` | `acd8e695ecae99f01b0080dc1dd35f4c8dfb14b4b4fa3edf9c92b34f223cee1d` |
| `release` (+100 XLM, ledger 6353315) | [`39e951…f9ab`](https://stellar.expert/explorer/testnet/tx/39e9512c9f2f4ea0a5867485838184de3be6bcd605bb89887eb461fe9d40f9ab) |
| Native XLM SAC | [`CDLZFC…CYSC`](https://stellar.expert/explorer/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC) |

All public values, including receipt keys and signatures, are in [`deployments/testnet-proof.json`](deployments/testnet-proof.json).

## Honest limits

- **Ed25519 still pays the fees.** Every Stellar transaction needs a source account that signs the envelope. The contract never calls `require_auth` on `release`, so the payout decision rests on ML-DSA-65 alone.
- **No arbitrator in V1.** A `Disputed` deal stays frozen until the funder signs `release`. A third-party ML-DSA arbitrator is future work.
- **A hash proves identity, not quality.** BellRelease proves which bytecode was paid for and deployed. It does not prove that the code is correct or audited.
- **Testnet only.** No mainnet deployment and no real funds.

## License

MIT — see [`LICENSE`](LICENSE).
