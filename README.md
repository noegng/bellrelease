# BellRelease — Post-Quantum Delivery-Gated Escrow on Stellar (Protocol 30 / CAP-87)

> **Funds release only when studio delivery and client acceptance pass native ML-DSA-65 (CAP-87) verification inside a Soroban smart contract — and the client can contest a bad delivery on-chain to freeze auto-release.**

**[Live Testnet Verifier + CAP-87 File Drop (no wallet required)](https://noegng.github.io/bellrelease/)** · Built for **Stellar Hacks · Full Orbit** (Dec 2026, Protocol 30 "Bell").

---

## Why BellRelease

When a security auditor delivers a report, or a team delivers a **Stellar Community Fund (SCF) grant milestone**, payment and cryptographic proof of *which exact version* was delivered are usually disconnected. Off-chain timestamping (e.g., OpenTimestamps) cannot hold or release funds, and pre-Bell contracts cannot verify NIST FIPS 204 post-quantum signatures natively.

**BellRelease** uses Stellar Protocol 30's native **CAP-87 `ml_dsa_65_verify`** host function with **three FIPS 204 domain-separated contexts** (`bellrelease:deliver:v1`, `bellrelease:accept:v1`, `bellrelease:reject:v1`):

| Action on Stellar Testnet (Protocol 30) | Verified Result |
|---|---|
| `create_deal` (buyer deposits `100 XLM` + 2 ML-DSA-65 public keys, `1,952 B` each) | Contract holds `100 XLM` (`Funded`) · [`167ae0...e1a1`](https://stellar.expert/explorer/testnet/tx/167ae07b7ea2bf99f97251b7190e981bba64576600c8abee194cc83f2bc2e1a1) |
| `deliver` with **1-byte tampered file** (`900 XLM` instead of `100 XLM`) | **Blocked in CAP-87** (`HostError: Error(Crypto, InvalidInput)`), funds untouched |
| `deliver` with **original file** + studio ML-DSA-65 sig (`3,309 B`, `deliver:v1`) | **Verified on-chain** (`Delivered`, funds still locked) · [`d26af7...b935`](https://stellar.expert/explorer/testnet/tx/d26af750179f6d1449b391db3b38c22548359b7487b4124e2eccc91b4fd1b935) |
| `release` with **original file** + client ML-DSA-65 sig (`3,309 B`, `accept:v1`) | **Atomic payout `+100 XLM`** (`10000 → 10100 XLM`, `Released`) · [`55e98e...ef09`](https://stellar.expert/explorer/testnet/tx/55e98eb63e4ec41797554b48d8a7a9ca7d1420f73a3b9234455bda5cf9bbef09) |
| Replay `release` / `claim` / `refund` after `Released` | **Blocked** (`Error(Contract, #6) InvalidState`) |
| **Buyer contests a bad delivery** (`contest` with `reject:v1` inside review window) | Deal enters **`Disputed`** · [`a69a2f...f078`](https://stellar.expert/explorer/testnet/tx/a69a2fb3aaaa15ac102b7599888b32046740371b495719a7cd9e0e431547f078) → **`claim()` permanently blocked (`#6`)** |
| Buyer ghosts after valid delivery (`now > review_deadline`, not disputed) | Permissionless `claim()` pays studio automatically (proven in `cargo test`) |
| Studio misses `delivery_deadline` (`Funded`) | Permissionless `refund()` returns funds to buyer (proven in `cargo test`) |

```mermaid
flowchart LR
  Buyer["Buyer"] -->|"create_deal (100 XLM + 2 ML-DSA-65 pks)"| Contract["BellRelease (Soroban P30)"]
  Tamper["1-Byte Tampered File"] -->|"deliver / verify_delivery"| Reject["BLOCKED in CAP-87 ml_dsa_65_verify"]
  Studio["Studio (deliver:v1)"] -->|"deliver (original_hash + sig)"| Contract
  BuyerAccept["Buyer (accept:v1)"] -->|"release (original_hash + sig)"| Payout["Atomic +100 XLM to Studio"]
  BuyerReject["Buyer (reject:v1)"] -->|"contest (within review window)"| Disputed["Disputed (claim & refund blocked)"]
```

---

## Verify Live on Stellar Testnet in 1 Command (Zero Keys Needed)

```bash
git clone https://github.com/noegng/bellrelease.git
cd bellrelease
pnpm install
pnpm verify
```

`pnpm verify` independently verifies **8/8 checks** live on Horizon & Soroban RPC (zero secrets):
1. Zero Stellar `S...` or ML-DSA secret keys in deployment artifacts.
2. `fixtures/deliverable-original.txt` and `fixtures/deliverable-tampered.txt` differ by strictly **1 byte** and match recorded SHA-256 digests.
3. Live `get_deal(deal_id)` shows `status = Released` and `delivered_hash == sha256(original)`.
4. `releaseTxHash` confirmed on Horizon (`ledger 6352975`) and seller gained `+100 XLM`.
5. Live RPC simulation `verify_delivery(deal_id, originalHash)` **passes** native CAP-87 `ml_dsa_65_verify`.
6. Live RPC simulation `verify_delivery(deal_id, tamperedHash)` **fails** inside CAP-87 `ml_dsa_65_verify` (`Error(Crypto, InvalidInput)`).
7. Live RPC simulation of replayed `release` fails with `Error(Contract, #6) InvalidState`.
8. Live **disputed deal** (`contest` with `bellrelease:reject:v1`): `status = Disputed (5)` and `claim()` blocked with `Error(Contract, #6)`.

```bash
cargo test                             # 20 Soroban contract tests (real ML-DSA-65 keys & sigs + contest/claim/refund)
pnpm test                              # 8 TypeScript FIPS 204 / canonical-message / leak-detection tests
pnpm --dir web install && pnpm web:dev # Static live browser verifier (auto-runs 8/8 + CAP-87 drag-and-drop)
pnpm demo:setup                        # Deploy a brand-new BellRelease on Testnet via Friendbot and run all proofs
```

---

## Live Testnet Evidence (Protocol 30 "Bell")

| Artifact | Value / Link |
|---|---|
| BellRelease Contract | [`CDXQAL...VTYS`](https://stellar.expert/explorer/testnet/contract/CDXQAL4WFUKJRJLKUV3M3OOVVC353BWD5LNWYW4RD23X3CCVEHUBVTYS) |
| Native XLM SAC | [`CDLZFC...CYSC`](https://stellar.expert/explorer/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC) |
| `create_deal` (`100 XLM`) | [`167ae0...e1a1`](https://stellar.expert/explorer/testnet/tx/167ae07b7ea2bf99f97251b7190e981bba64576600c8abee194cc83f2bc2e1a1) |
| `deliver` (ML-DSA-65 verified) | [`d26af7...b935`](https://stellar.expert/explorer/testnet/tx/d26af750179f6d1449b391db3b38c22548359b7487b4124e2eccc91b4fd1b935) |
| `release` (ML-DSA-65 verified, `+100 XLM`) | [`55e98e...ef09`](https://stellar.expert/explorer/testnet/tx/55e98eb63e4ec41797554b48d8a7a9ca7d1420f73a3b9234455bda5cf9bbef09) (ledger `6352975`) |
| `contest` (`Disputed`, blocks `claim()`) | [`a69a2f...f078`](https://stellar.expert/explorer/testnet/tx/a69a2fb3aaaa15ac102b7599888b32046740371b495719a7cd9e0e431547f078) |

## Honest Limits

- **Payout accounts remain Ed25519**: ML-DSA-65 protects the delivery, acceptance, and dispute proofs on-chain; recipient Stellar accounts still use standard Stellar keys.
- **Dispute resolution in V1**: `contest()` freezes funds in `Disputed` (blocking `claim()` and `refund()`) until the buyer later signs `release()` upon amicable resolution. A V2 adds a third-party ML-DSA arbitrator (2/3 quorum).
- **Off-chain file storage**: only the 32-byte SHA-256 hash and the 3,309-byte ML-DSA-65 delivery signature are stored on-chain; the deliverable file stays private between parties.

## License

MIT — see [`LICENSE`](LICENSE).
