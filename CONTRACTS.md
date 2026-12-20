# BellRelease — Frozen Contract & Interface Specification (v1.1)

> Frozen at M0 after pre-build review (Opus) + Option A (`review_window_ledgers` + `claim`). Any change requires updating this file and tests on both sides in the same commit.

## 1. Soroban Contract: `bellrelease` (`contracts/bellrelease`)

### Domain Separation (NIST FIPS 204 `context`, ASCII, no null terminator)
- `CTX_DELIVER = b"bellrelease:deliver:v1"` (22 bytes — studio delivery note / *bon de livraison*)
- `CTX_ACCEPT  = b"bellrelease:accept:v1"`  (21 bytes — client acceptance receipt / *PV de recette*)
- `CTX_REJECT  = b"bellrelease:reject:v1"`  (21 bytes — client dispute notice / *contestation*)

### Canonical Signed Message (`Bytes`, exact 128 bytes)
```text
msg = network_id (32 bytes) || contract_id (32 bytes) || deal_id (32 bytes) || file_hash (32 bytes)
```
- Rust:
  - `network_id`: `env.ledger().network_id()` (`BytesN<32>`)
  - `contract_id`: `match env.current_contract_address().to_payload() { Some(AddressPayload::ContractIdHash(h)) => h, _ => ... }` (`BytesN<32>`)
- TypeScript:
  - `network_id`: `sha256(utf8(networkPassphrase))` (32 bytes)
  - `contract_id`: `StrKey.decodeContract(contractId)` (32 bytes)

### Bounds & Storage TTL
- `MAX_DEADLINE_LEDGERS: u32 = 650_000` (~37 days at 5 s/ledger)
- `MAX_REVIEW_LEDGERS: u32 = 172_800` (~10 days at 5 s/ledger)
- `TTL_MARGIN_LEDGERS: u32 = 17_280 * 7` (~7 days past the latest deadline)
- Persistent storage for `Deal(deal_id)`, TTL extended on every write to at least `max(deadline, review_deadline) + TTL_MARGIN_LEDGERS`.

### Types
```rust
#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum DealStatus {
    Funded = 1,
    Delivered = 2,
    Released = 3,
    Refunded = 4,
    Disputed = 5,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Deal {
    pub deal_id: BytesN<32>,
    pub buyer: Address,
    pub seller: Address,
    pub token: Address,
    pub amount: i128,
    pub seller_pq_pk: BytesN<1952>,
    pub buyer_pq_pk: BytesN<1952>,
    pub delivery_deadline: u32,
    pub review_window_ledgers: u32,
    pub review_deadline: Option<u32>,
    pub status: DealStatus,
    pub delivered_hash: Option<BytesN<32>>,
    pub delivered_sig: Option<BytesN<3309>>,
}
```

### Error Codes (`#[contracterror]`, `u32`)
| Code | Variant | Meaning |
|---:|---|---|
| 1 | `InvalidAmount` | `amount <= 0` |
| 2 | `InvalidDeadline` | `delivery_deadline <= now`, `delivery_deadline > now + MAX_DEADLINE_LEDGERS`, `review_window_ledgers == 0`, or `review_window_ledgers > MAX_REVIEW_LEDGERS` |
| 3 | `InvalidParties` | `buyer == seller` or `seller_pq_pk == buyer_pq_pk` |
| 4 | `DealAlreadyExists` | `deal_id` already used |
| 5 | `DealNotFound` | unknown `deal_id` |
| 6 | `InvalidState` | action not allowed in current `DealStatus` |
| 7 | `DeadlinePassed` | `deliver` called after `delivery_deadline` |
| 8 | `DeadlineNotReached` | `refund` called at/before `delivery_deadline`, or `claim` called at/before `review_deadline` |
| 9 | `HashMismatch` | `release` `file_hash` does not match `delivered_hash` |

*(Note: an invalid ML-DSA-65 signature panics natively inside the Soroban host function `env.crypto().ml_dsa_65_verify`, rolling back the entire transaction so funds remain untouched.)*

### Public Methods
1. `create_deal(env, deal_id: BytesN<32>, buyer: Address, seller: Address, token: Address, amount: i128, seller_pq_pk: BytesN<1952>, buyer_pq_pk: BytesN<1952>, delivery_deadline: u32, review_window_ledgers: u32) -> Result<Deal, BellReleaseError>`
   - Requires `buyer.require_auth()`.
   - Validates amount, parties, deadlines, unused `deal_id`.
   - Transfers `amount` of `token` from `buyer` to `env.current_contract_address()`.
   - Stores `Deal` (`status = Funded`, `review_deadline = None`, `delivered_hash = None`, `delivered_sig = None`), extends TTL, emits `DealCreated`.
2. `deliver(env, deal_id: BytesN<32>, file_hash: BytesN<32>, seller_pq_sig: BytesN<3309>) -> Result<Deal, BellReleaseError>`
   - Permissionless (authorized by `seller_pq_pk`).
   - Checks `status == Funded` and `now <= delivery_deadline`.
   - Verifies `env.crypto().ml_dsa_65_verify(&deal.seller_pq_pk, &canonical_msg(deal_id, file_hash), &seller_pq_sig, &CTX_DELIVER)`.
   - Sets `status = Delivered`, `delivered_hash = Some(file_hash)`, `delivered_sig = Some(seller_pq_sig)`, `review_deadline = Some(now.saturating_add(deal.review_window_ledgers))`. Extends TTL, emits `DealDelivered`.
3. `release(env, deal_id: BytesN<32>, file_hash: BytesN<32>, buyer_pq_sig: BytesN<3309>) -> Result<Deal, BellReleaseError>`
   - Permissionless (authorized by `buyer_pq_pk`).
   - Checks `status == Delivered || status == Disputed` and `delivered_hash == Some(file_hash)` (else `HashMismatch`).
   - Verifies `env.crypto().ml_dsa_65_verify(&deal.buyer_pq_pk, &canonical_msg(deal_id, file_hash), &buyer_pq_sig, &CTX_ACCEPT)`.
   - Sets `status = Released` **before** `token.transfer(&contract, &deal.seller, &deal.amount)`. Emits `DealReleased`.
4. `contest(env, deal_id: BytesN<32>, file_hash: BytesN<32>, buyer_pq_sig: BytesN<3309>) -> Result<Deal, BellReleaseError>`
   - Permissionless (authorized by `buyer_pq_pk` with `CTX_REJECT`).
   - Checks `status == Delivered`, `now <= review_deadline` (else `DeadlinePassed`), and `delivered_hash == Some(file_hash)` (else `HashMismatch`).
   - Verifies `env.crypto().ml_dsa_65_verify(&deal.buyer_pq_pk, &canonical_msg(deal_id, file_hash), &buyer_pq_sig, &CTX_REJECT)`.
   - Sets `status = Disputed`, permanently blocking `claim()` and `refund()`. Funds can only move if the buyer later signs `release()`. Emits `DealDisputed`.
5. `claim(env, deal_id: BytesN<32>) -> Result<Deal, BellReleaseError>`
   - Permissionless auto-release (Upwork-style review window).
   - Checks `status == Delivered` and `now > review_deadline` (else `DeadlineNotReached`).
   - Sets `status = Released` **before** `token.transfer(&contract, &deal.seller, &deal.amount)`. Emits `DealClaimed`.
5. `refund(env, deal_id: BytesN<32>) -> Result<Deal, BellReleaseError>`
   - Permissionless refund (only when nothing was delivered in time; funds always return to `deal.buyer`).
   - Checks `status == Funded` (cannot refund once `Delivered`) and `now > delivery_deadline` (else `DeadlineNotReached`).
   - Sets `status = Refunded` **before** `token.transfer(&contract, &deal.buyer, &deal.amount)`. Emits `DealRefunded`.
6. `verify_delivery(env, deal_id: BytesN<32>, file_hash: BytesN<32>) -> Result<(), BellReleaseError>`
   - Read-only CAP-87 verifier for judges & browser drag-and-drop.
   - Loads `Deal`, requires `delivered_sig = Some(sig)` (else `InvalidState`).
   - Calls `env.crypto().ml_dsa_65_verify(&deal.seller_pq_pk, &canonical_msg(deal_id, file_hash), &sig, &CTX_DELIVER)` **directly** (no prior `HashMismatch` shortcut), so a 1-byte tampered file fails inside CAP-87 ML-DSA-65!
7. `get_deal(env, deal_id: BytesN<32>) -> Result<Deal, BellReleaseError>`

## 2. Deployment & Proof Artifacts (`deployments/`)

### `deployments/testnet.json` (public, no secrets)
```json
{
  "network": "testnet",
  "horizonUrl": "https://horizon-testnet.stellar.org",
  "rpcUrl": "https://soroban-testnet.stellar.org",
  "networkPassphrase": "Test SDF Network ; September 2015",
  "assetCode": "XLM",
  "tokenContractId": "C...",
  "bellreleaseContractId": "C...",
  "buyerPublicKey": "G...",
  "sellerPublicKey": "G...",
  "dealIdHex": "...",
  "amountStroops": "1000000000",
  "deliveryDeadline": 0,
  "reviewWindowLedgers": 17280,
  "deployedAt": "2026-12-20T..."
}
```

### `deployments/testnet-proof.json` (public, verifiable by judge)
```json
{
  "dealIdHex": "...",
  "originalFileName": "shipped-contract.wasm",
  "originalFileHashHex": "...",
  "tamperedFileName": "shipped-contract-tampered.wasm",
  "tamperedFileHashHex": "...",
  "createDealTxHash": "...",
  "rejectTamperedDeliverError": "...",
  "deliverTxHash": "...",
  "releaseTxHash": "...",
  "releaseLedger": 0,
  "rejectReplayReleaseError": "Error(Contract, #6)",
  "sellerBalanceBefore": "...",
  "sellerBalanceAfter": "..."
}
```
