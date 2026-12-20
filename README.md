# BellRelease — Post-Quantum Delivery-Gated Escrow on Stellar (Protocol 30 / CAP-87)

> **Funds release only when both studio delivery and client acceptance pass native ML-DSA-65 (CAP-87) signature verification inside a Soroban smart contract.**

**[Live Testnet Verifier + CAP-87 File Drop (no wallet required)](https://noegng.github.io/bellrelease/)** · Built for **Stellar Hacks · Full Orbit** (Dec 2026, Protocol 30 "Bell").

---

## Why BellRelease

When a studio or freelancer delivers a final file (audit report, design, contract), payment and proof of *which exact version* was delivered are usually disconnected. Off-chain timestamping (e.g., OpenTimestamps) cannot hold or release funds, and pre-Bell smart contracts cannot verify NIST FIPS 204 post-quantum signatures natively.

**BellRelease** uses Stellar Protocol 30's native **CAP-87 `ml_dsa_65_verify`** host function to bind atomic escrow release to post-quantum delivery & acceptance proofs:

| Action on a 100 XLM deal | Result on Stellar Testnet (Protocol 30) |
|---|---|
| `create_deal` (buyer deposits `100 XLM` with 2 ML-DSA-65 public keys, `1,952 B` each) | Contract holds `100 XLM` (`Funded`) · [`ad671a...903b`](https://stellar.expert/explorer/testnet/tx/ad671ad8a91805d4c301cdda7a7fdb4501405eeaa81b33886b531b0ec0e4903b) |
| `deliver` with **1-byte tampered file** (`900 XLM` instead of `100 XLM`) | **Blocked in CAP-87** (`HostError: Error(Crypto, InvalidInput)`), funds untouched |
| `deliver` with **original file** + studio ML-DSA-65 signature (`3,309 B`, `bellrelease:deliver:v1`) | **Verified on-chain** (`Delivered`, funds still locked) · [`cd20d6...ffc5`](https://stellar.expert/explorer/testnet/tx/cd20d695e3add8820b32f381f183af68c611e629db037e1e38daf9e718d8ffc5) |
| `release` with **original file** + client ML-DSA-65 signature (`3,309 B`, `bellrelease:accept:v1`) | **Atomic payout `+100 XLM`** to studio (`10000 → 10100 XLM`, `Released`) · [`50c9cd...67bf`](https://stellar.expert/explorer/testnet/tx/50c9cd66392b6f16ba87bc1ee12e44b29c9ac52d907a534efb3b43ab095567bf) |
| Replay `release` / `claim` / `refund` after `Released` | **Blocked** (`Error(Contract, #6) InvalidState`) |
| Buyer ghosts after delivery (`now > review_deadline`) | Permissionless `claim()` pays studio automatically (proven in `cargo test`) |
| Studio misses `delivery_deadline` (`Funded`) | Permissionless `refund()` returns `100 XLM` to buyer (proven in `cargo test`) |

```mermaid
flowchart LR
  Buyer["Buyer"] -->|"create_deal (100 XLM + 2 ML-DSA-65 pks)"| Contract["BellRelease (Soroban P30)"]
  Tamper["1-Byte Tampered File"] -->|"deliver / verify_delivery"| Reject["BLOCKED in CAP-87 ml_dsa_65_verify"]
  Studio["Studio (Delivery Note)"] -->|"deliver (original_hash + ML-DSA-65 sig)"| Contract
  BuyerPQ["Buyer (Acceptance Receipt)"] -->|"release (original_hash + ML-DSA-65 sig)"| Contract
  Contract -->|"Atomic transfer: +100 XLM"| Seller["Studio (+100 XLM)"]
```

---

## Verify Live on Stellar Testnet in 1 Command (Zero Keys Needed)

```bash
git clone https://github.com/noegng/bellrelease.git
cd bellrelease
pnpm install
pnpm verify
```

`pnpm verify` reads [`deployments/testnet.json`](deployments/testnet.json), [`deployments/testnet-proof.json`](deployments/testnet-proof.json), and [`fixtures/`](fixtures/), then independently verifies **7/7 checks** live on Horizon & Soroban RPC:
1. Zero Stellar `S...` or ML-DSA secret keys in deployment artifacts.
2. `fixtures/deliverable-original.txt` and `fixtures/deliverable-tampered.txt` differ by strictly **1 byte** and match recorded SHA-256 digests.
3. Live `get_deal(deal_id)` shows `status = Released` and `delivered_hash == sha256(original)`.
4. `releaseTxHash` confirmed on Horizon (`ledger 6351199`) and seller gained `+100 XLM`.
5. Live RPC simulation `verify_delivery(deal_id, originalHash)` **passes** native CAP-87 `ml_dsa_65_verify`.
6. Live RPC simulation `verify_delivery(deal_id, tamperedHash)` **fails** inside CAP-87 `ml_dsa_65_verify` (`Error(Crypto, InvalidInput)`).
7. Live RPC simulation of replayed `release` fails with `Error(Contract, #6) InvalidState`.

```bash
cargo test                             # 18 Soroban contract tests (real ML-DSA-65 keys & signatures + Option A claim/refund)
pnpm test                              # 8 TypeScript FIPS 204 / canonical-message / leak-detection tests
pnpm --dir web install && pnpm web:dev # Static live browser verifier (auto-runs 7/7 + CAP-87 drag-and-drop)
pnpm demo:setup                        # Deploy a brand-new BellRelease on Testnet via Friendbot and run all proofs
```

---

## Live Testnet Evidence (Protocol 30 "Bell")

| Artifact | Value / Link |
|---|---|
| BellRelease Contract | [`CA35JT...F2GA`](https://stellar.expert/explorer/testnet/contract/CA35JTT4RBFX4WINENKLKNPIPS4YFNFQ3MXS6B5FVJLFHGXHAC4BF2GA) |
| Native XLM SAC | [`CDLZFC...CYSC`](https://stellar.expert/explorer/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC) |
| `create_deal` (`100 XLM`) | [`ad671a...903b`](https://stellar.expert/explorer/testnet/tx/ad671ad8a91805d4c301cdda7a7fdb4501405eeaa81b33886b531b0ec0e4903b) |
| `deliver` (ML-DSA-65 verified) | [`cd20d6...ffc5`](https://stellar.expert/explorer/testnet/tx/cd20d695e3add8820b32f381f183af68c611e629db037e1e38daf9e718d8ffc5) |
| `release` (ML-DSA-65 verified, `+100 XLM`) | [`50c9cd...67bf`](https://stellar.expert/explorer/testnet/tx/50c9cd66392b6f16ba87bc1ee12e44b29c9ac52d907a534efb3b43ab095567bf) (ledger `6351199`) |

## Honest Limits

- **Payout accounts remain Ed25519**: ML-DSA-65 protects the delivery/acceptance proofs and release condition on-chain; recipient Stellar accounts still use standard Stellar keys.
- **No third-party dispute arbitrator in V1**: after `deliver`, if the buyer does not sign `release`, the studio can call `claim` once `review_deadline` passes (Upwork-style auto-release). Active dispute arbitration belongs in V2.
- **Off-chain file storage**: only the 32-byte SHA-256 hash and the 3,309-byte ML-DSA-65 delivery signature are stored on-chain; the deliverable file itself stays private between parties.

## License

MIT — see [`LICENSE`](LICENSE).
