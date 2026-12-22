# BellRelease · Full HD sale on Stellar

The [Soroban escrow](prototype-c/contract-hd/src/lib.rs) holds the buyer’s payment. The [editor’s verifier](prototype-c/src/hd/buyer.ts) checks the photo before the buyer signs. A payment alone cannot establish that the buyer ran those checks.

## How a sale settles

| Call | Who authorizes it | Effect |
|---|---|---|
| `fund_hd` | Buyer | Transfers funds to escrow and binds the offer to the sale. The initial deadline must be at least 120 ledgers ahead. |
| `lock_claim` | Seller | On or before the initial deadline, reserves a 720-ledger claim window without disclosing the secret. |
| `claim` | Anyone presenting the matching secret | Through the active deadline, pays the specified seller. The release secret becomes public. |
| `refund` | Anyone | After the active deadline, returns unclaimed funds to the buyer. |
| `get_deal`, `hd_vk_sha256` | Read only | Return the deal state and the expected verification key digest, respectively. |

A funded deal uses its original deadline until locked. A locked deal uses the reveal deadline. The seller should confirm the lock before revealing the secret. Disclosure can precede final settlement. A prolonged outage could let the buyer recover both the image and the payment.

## What the buyer verifies

The [tile circuit](prototype-c/circuits/zkcp_tile_lib.circom) checks the relationship between each encrypted tile and a preview formed by averaging 8 × 8 blocks. The editor checks the complete set of proofs (225 for a Full HD photo), the ciphertexts, the manifest and the expected sale binding locally. This does not certify authorship, sharpness or editorial rights.

The [sale record](prototype-c/deployments/hd-testnet.json) and the [two-sided sale](prototype-c/deployments/two-sided-sale.json) contain the contract ID, Wasm digest, parties, amounts and transaction hashes. Run `pnpm hd:install` then `pnpm verify` at the repository root to compare it with Stellar testnet. The [integration example](prototype-c/examples/check-offer.ts) demonstrates the offline portion.

## Known limits

The deployed contract is unchanged since the recorded sales. These points need a new version or care off chain.

- **Occupied sale number.** `deal_id` and `key_lock` are single-use for everyone. Someone who sees them before `fund_hd` is included can fund a tiny sale under the same values. The buyer’s call then fails and the price stays with the buyer, but the seller must make a new offer. [`sale.ts`](prototype-c/scripts/sale.ts) draws random 64-bit sale numbers and shares them only in the offer file, which leaves the interval between broadcast and inclusion.
- **Early lock.** `lock_claim` replaces the deadline with the current ledger + 720. On a sale with a more distant deadline, that brings it closer. [`sellerStep`](prototype-c/src/seller.ts) refuses to lock that early.
- **Setup trust.** The proving key has one contribution. Whoever kept its secret could forge a proof for an encrypted photo that does not match the preview.
- **Outage after reveal.** If the key becomes visible and the claim misses the window, the buyer can get both the photo and the refund.

## Earlier experiments

[`legacy/`](legacy/) and the smaller `prototype-c/contract/` escrow are earlier implementations. They do not settle the HD sale. The HD circuit still imports shared code from `zk/`. The [previous interface](https://github.com/noegng/bellrelease/blob/3cf39de/CONTRACTS.md) is archived with its original revision.
