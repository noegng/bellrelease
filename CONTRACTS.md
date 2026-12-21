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

The [tile circuit](prototype-c/circuits/zkcp_tile_lib.circom) checks the relationship between each encrypted tile and a preview formed by averaging 8 × 8 blocks. The editor checks the complete set of 225 proofs, the ciphertexts, the manifest and the expected sale binding locally. This does not certify authorship, sharpness or editorial rights.

The [sale record](prototype-c/deployments/hd-testnet.json) contains the contract ID, Wasm digest, parties, amounts and transaction hashes. Run `pnpm hd:install` then `pnpm verify` at the repository root to compare it with Stellar testnet. The [integration example](prototype-c/examples/check-offer.ts) demonstrates the offline portion.

## Earlier experiments

The root `contracts/` and `delivery/` directories and the smaller `prototype-c/contract/` escrow are earlier implementations. They do not settle the HD sale. The HD circuit still imports shared code from `zk/`. The [previous interface](https://github.com/noegng/bellrelease/blob/3cf39de/CONTRACTS.md) is archived with its original revision.
