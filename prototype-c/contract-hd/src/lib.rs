#![no_std]
//! BellRelease prototype C · HD escrow: one 1920×1080 photo sold as 225 tile proofs, without a custodian.
//!
//! Separate contract from the 128×72 escrow (`contract/`, deployed instance unchanged). The 225 Groth16
//! proofs are too many to verify on chain (≈ 29 M instructions each); the agency verifies all of them
//! locally before signing `fund_hd`, and this contract binds the payment to exactly what it verified:
//!
//! - `fund_hd` recomputes `sale_binding = SHA-256(domain ‖ network id ‖ offer_binding(terms) ‖ manifest_root)`
//!   (first byte cleared), the value that every tile proof carries as a public input. `offer_binding` covers
//!   this contract, the deal id, seller, agency, token, price and deadline; `manifest_root` covers the
//!   geometry, tile count, release lock, agency key, ephemeral key and every tile's commitments. The agency
//!   simulates `fund_hd` and signs only if the returned value equals the one its 225 verified proofs carry.
//! - `key_lock` and `deal_id` are single-use in this contract: one release secret pays at most once.
//! - `lock_claim`, `claim` and `refund` are those of the 128×72 escrow (same reveal window of 720 ledgers).

// Same circomlib-compatible Poseidon as the 128×72 escrow, shared source.
#[path = "../../contract/src/poseidon.rs"]
mod poseidon;
#[path = "../../contract/src/poseidon_params.rs"]
mod poseidon_params;

use soroban_sdk::{contract, contracterror, contractevent, contractimpl, contracttype, token, Address, Bytes, BytesN, Env};

pub use poseidon::poseidon1;

pub const BINDING_DOMAIN: &[u8] = b"bellrelease-c:offer:v1";
pub const SALE_DOMAIN: &[u8] = b"bellrelease-c:hd-sale:v2";
pub const MIN_CLAIM_WINDOW: u32 = 120;
pub const REVEAL_WINDOW: u32 = 720;
/// SHA-256 of `fixtures/hd-vkey.json`: the tile verification key the agency must use (test-checked).
pub const HD_VK_SHA256: [u8; 32] = [
    0x69, 0xf6, 0x58, 0x45, 0x61, 0x6c, 0xb9, 0xaf, 0xf6, 0xf4, 0x19, 0x9e, 0x3b, 0xda, 0xf1, 0x4d, 0x01, 0x03, 0x04, 0x92, 0x43, 0x59, 0x7d, 0x13,
    0x7c, 0xbc, 0x2b, 0x1c, 0xc4, 0x56, 0x63, 0x5c,
];
/// BN254 scalar field modulus, big-endian: `claim` only accepts canonical preimages.
pub const BN254_FR_MODULUS_BE: [u8; 32] = [
    0x30, 0x64, 0x4e, 0x72, 0xe1, 0x31, 0xa0, 0x29, 0xb8, 0x50, 0x45, 0xb6, 0x81, 0x81, 0x58, 0x5d, 0x28, 0x33, 0xe8, 0x48, 0x79, 0xb9, 0x70, 0x91,
    0x43, 0xe1, 0xf5, 0x93, 0xf0, 0x00, 0x00, 0x01,
];

/// What the agency verified locally, bound to the payment by `fund_hd`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HdOffer {
    /// Poseidon(key_secret): one secret opens the 225 tiles, only with the agency's Baby Jubjub key.
    pub key_lock: BytesN<32>,
    /// SHA-256 manifest of the public offer (`src/hd/sale.ts` `manifestRoot`).
    pub manifest_root: BytesN<32>,
    pub tile_count: u32,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DealState {
    Funded,
    ClaimLocked,
    Claimed,
    Refunded,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HdDeal {
    pub buyer: Address,
    pub seller: Address,
    pub token: Address,
    pub amount: i128,
    pub claim_deadline: u32,
    pub offer: HdOffer,
    /// Public input of every tile proof; recomputed here from the network, the terms and the manifest.
    pub sale_binding: BytesN<32>,
    pub state: DealState,
    pub reveal_deadline: Option<u32>,
    pub key_secret: Option<BytesN<32>>,
}

#[contracttype]
enum DataKey {
    Deal(u64),
    KeyLock(BytesN<32>),
}

/// Same codes as the 128×72 escrow where the meaning is the same.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    InvalidAmount = 1,
    SameParty = 2,
    DealExists = 3,
    KeyLockUsed = 4,
    DeadlineTooSoon = 5,
    NonCanonicalInput = 7,
    DealNotFound = 9,
    NotFunded = 10,
    ClaimWindowClosed = 11,
    WrongKey = 12,
    ClaimWindowOpen = 13,
    NoTiles = 14,
}

#[contractevent(topics = ["funded_hd"], data_format = "single-value")]
pub struct FundedHd {
    #[topic]
    pub deal_id: u64,
    pub sale_binding: BytesN<32>,
}

#[contractevent(topics = ["claim_locked"], data_format = "single-value")]
pub struct ClaimLocked {
    #[topic]
    pub deal_id: u64,
    pub reveal_deadline: u32,
}

#[contractevent(topics = ["claimed"], data_format = "single-value")]
pub struct Claimed {
    #[topic]
    pub deal_id: u64,
    pub key_secret: BytesN<32>,
}

#[contractevent(topics = ["refunded"], data_format = "single-value")]
pub struct Refunded {
    #[topic]
    pub deal_id: u64,
    pub amount: i128,
}

fn push_strkey(out: &mut Bytes, address: &Address) {
    let s = address.to_string();
    let mut buf = [0u8; 56];
    s.copy_into_slice(&mut buf[..s.len() as usize]);
    out.extend_from_slice(&buf[..s.len() as usize]);
}

/// Same terms digest as the 128×72 escrow (`src/binding.ts`); this contract's address is inside.
#[allow(clippy::too_many_arguments)]
pub fn offer_binding(env: &Env, contract: &Address, deal_id: u64, seller: &Address, buyer: &Address, token: &Address, amount: i128, claim_deadline: u32) -> BytesN<32> {
    let mut msg = Bytes::from_slice(env, BINDING_DOMAIN);
    push_strkey(&mut msg, contract);
    msg.extend_from_array(&deal_id.to_be_bytes());
    push_strkey(&mut msg, seller);
    push_strkey(&mut msg, buyer);
    push_strkey(&mut msg, token);
    msg.extend_from_array(&amount.to_be_bytes());
    msg.extend_from_array(&claim_deadline.to_be_bytes());
    let mut digest = env.crypto().sha256(&msg).to_array();
    digest[0] = 0;
    BytesN::from_array(env, &digest)
}

/// Mirrors `saleBinding` in `src/hd/sale.ts`, with the network id of the ledger executing the call.
pub fn sale_binding(env: &Env, offer_binding: &BytesN<32>, manifest_root: &BytesN<32>) -> BytesN<32> {
    let mut msg = Bytes::from_slice(env, SALE_DOMAIN);
    msg.extend_from_array(&env.ledger().network_id().to_array());
    msg.extend_from_array(&offer_binding.to_array());
    msg.extend_from_array(&manifest_root.to_array());
    let mut digest = env.crypto().sha256(&msg).to_array();
    digest[0] = 0;
    BytesN::from_array(env, &digest)
}

fn load(env: &Env, deal_id: u64) -> Result<HdDeal, Error> {
    env.storage().persistent().get(&DataKey::Deal(deal_id)).ok_or(Error::DealNotFound)
}

fn save(env: &Env, deal_id: u64, deal: &HdDeal) {
    env.storage().persistent().set(&DataKey::Deal(deal_id), deal);
}

fn claim_window_end(deal: &HdDeal) -> Option<u32> {
    match deal.state {
        DealState::Funded => Some(deal.claim_deadline),
        DealState::ClaimLocked => deal.reveal_deadline,
        DealState::Claimed | DealState::Refunded => None,
    }
}

#[contract]
pub struct ZkcpHdEscrow;

#[contractimpl]
impl ZkcpHdEscrow {
    /// Agency locks `amount` for the HD offer it verified; returns the sale binding its proofs must carry.
    #[allow(clippy::too_many_arguments)]
    pub fn fund_hd(env: Env, buyer: Address, deal_id: u64, seller: Address, token: Address, amount: i128, claim_deadline: u32, offer: HdOffer) -> Result<BytesN<32>, Error> {
        buyer.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if buyer == seller {
            return Err(Error::SameParty);
        }
        if offer.tile_count == 0 {
            return Err(Error::NoTiles);
        }
        if offer.key_lock.to_array() >= BN254_FR_MODULUS_BE {
            return Err(Error::NonCanonicalInput);
        }
        if env.storage().persistent().has(&DataKey::Deal(deal_id)) {
            return Err(Error::DealExists);
        }
        if env.storage().persistent().has(&DataKey::KeyLock(offer.key_lock.clone())) {
            return Err(Error::KeyLockUsed);
        }
        if claim_deadline < env.ledger().sequence().saturating_add(MIN_CLAIM_WINDOW) {
            return Err(Error::DeadlineTooSoon);
        }

        let this = env.current_contract_address();
        let terms = offer_binding(&env, &this, deal_id, &seller, &buyer, &token, amount, claim_deadline);
        let binding = sale_binding(&env, &terms, &offer.manifest_root);
        env.storage().persistent().set(&DataKey::KeyLock(offer.key_lock.clone()), &deal_id);
        save(
            &env,
            deal_id,
            &HdDeal {
                buyer: buyer.clone(),
                seller,
                token: token.clone(),
                amount,
                claim_deadline,
                offer,
                sale_binding: binding.clone(),
                state: DealState::Funded,
                reveal_deadline: None,
                key_secret: None,
            },
        );
        // A failing transfer (e.g. insufficient balance) reverts every write above.
        token::Client::new(&env, &token).transfer(&buyer, &this, &amount);
        FundedHd { deal_id, sale_binding: binding.clone() }.publish(&env);
        Ok(binding)
    }

    /// Seller only, no secret: before the claim deadline, freezes `refund` for `REVEAL_WINDOW` ledgers.
    pub fn lock_claim(env: Env, deal_id: u64) -> Result<u32, Error> {
        let mut deal = load(&env, deal_id)?;
        deal.seller.require_auth();
        if deal.state != DealState::Funded {
            return Err(Error::NotFunded);
        }
        let now = env.ledger().sequence();
        if now > deal.claim_deadline {
            return Err(Error::ClaimWindowClosed);
        }
        let reveal_deadline = now.saturating_add(REVEAL_WINDOW);
        deal.state = DealState::ClaimLocked;
        deal.reveal_deadline = Some(reveal_deadline);
        save(&env, deal_id, &deal);
        ClaimLocked { deal_id, reveal_deadline }.publish(&env);
        Ok(reveal_deadline)
    }

    /// Permissionless: whoever presents the hash-lock preimage while the claim window is open pays the seller.
    pub fn claim(env: Env, deal_id: u64, key_secret: BytesN<32>) -> Result<(), Error> {
        let mut deal = load(&env, deal_id)?;
        let end = claim_window_end(&deal).ok_or(Error::NotFunded)?;
        if env.ledger().sequence() > end {
            return Err(Error::ClaimWindowClosed);
        }
        if key_secret.to_array() >= BN254_FR_MODULUS_BE {
            return Err(Error::NonCanonicalInput);
        }
        if poseidon1(&env, &key_secret) != deal.offer.key_lock {
            return Err(Error::WrongKey);
        }
        deal.state = DealState::Claimed;
        deal.key_secret = Some(key_secret.clone());
        save(&env, deal_id, &deal);
        token::Client::new(&env, &deal.token).transfer(&env.current_contract_address(), &deal.seller, &deal.amount);
        Claimed { deal_id, key_secret }.publish(&env);
        Ok(())
    }

    /// Permissionless: once the claim window has closed, an unclaimed escrow returns to the agency.
    pub fn refund(env: Env, deal_id: u64) -> Result<(), Error> {
        let mut deal = load(&env, deal_id)?;
        let end = claim_window_end(&deal).ok_or(Error::NotFunded)?;
        if env.ledger().sequence() <= end {
            return Err(Error::ClaimWindowOpen);
        }
        deal.state = DealState::Refunded;
        save(&env, deal_id, &deal);
        token::Client::new(&env, &deal.token).transfer(&env.current_contract_address(), &deal.buyer, &deal.amount);
        Refunded { deal_id, amount: deal.amount }.publish(&env);
        Ok(())
    }

    pub fn get_deal(env: Env, deal_id: u64) -> Option<HdDeal> {
        env.storage().persistent().get(&DataKey::Deal(deal_id))
    }

    pub fn hd_vk_sha256(env: Env) -> BytesN<32> {
        BytesN::from_array(&env, &HD_VK_SHA256)
    }
}

#[cfg(test)]
mod test;
