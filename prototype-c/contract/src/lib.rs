#![no_std]
//! BellRelease prototype C · prefunded ZKCP escrow for one private photo sale, without a custodian.
//!
//! 1. `fund`: the agency locks the price after the contract verifies the seller's Groth16 proof that the
//!    published ciphertext decrypts, for this agency only, to the original whose 2×2 preview it saw.
//! 2. `claim`: anyone presenting `key_secret` with `Poseidon(key_secret) == key_lock` before the deadline
//!    pays the seller; the secret becomes public, but only the agency's Baby Jubjub key turns it into the
//!    decryption key.
//! 3. `refund`: after the deadline, an unclaimed escrow returns to the agency.

mod groth16;
mod poseidon;
mod poseidon_params;
mod vk;

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, Bytes, BytesN, Env,
};

pub use groth16::{Groth16Proof, VerifierError, BN254_FR_MODULUS_BE};
pub use poseidon::poseidon1;

pub const BINDING_DOMAIN: &[u8] = b"bellrelease-c:offer:v1";
/// The claim window must leave the seller time to reveal safely (~10 min at 5 s per ledger).
pub const MIN_CLAIM_WINDOW: u32 = 120;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Offer {
    pub orig_commitment: BytesN<32>,
    pub preview_commitment: BytesN<32>,
    pub ct_commitment: BytesN<32>,
    pub key_lock: BytesN<32>,
    pub buyer_pk_x: BytesN<32>,
    pub buyer_pk_y: BytesN<32>,
    pub eph_pk_x: BytesN<32>,
    pub eph_pk_y: BytesN<32>,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DealState {
    Funded,
    Claimed,
    Refunded,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Deal {
    pub buyer: Address,
    pub seller: Address,
    pub token: Address,
    pub amount: i128,
    pub claim_deadline: u32,
    pub offer: Offer,
    pub state: DealState,
    /// Set by `claim`: the released secret, public from then on.
    pub key_secret: Option<BytesN<32>>,
}

#[contracttype]
enum DataKey {
    Deal(u64),
    KeyLock(BytesN<32>),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    InvalidAmount = 1,
    SameParty = 2,
    DealExists = 3,
    KeyLockUsed = 4,
    DeadlineTooSoon = 5,
    InvalidProof = 6,
    NonCanonicalInput = 7,
    InvalidProofPoint = 8,
    DealNotFound = 9,
    NotFunded = 10,
    ClaimWindowClosed = 11,
    WrongKey = 12,
    ClaimWindowOpen = 13,
}

impl From<VerifierError> for Error {
    fn from(e: VerifierError) -> Self {
        match e {
            VerifierError::NonCanonicalPublicInput => Error::NonCanonicalInput,
            VerifierError::InvalidProofPoint => Error::InvalidProofPoint,
        }
    }
}

#[contractevent(topics = ["funded"], data_format = "single-value")]
pub struct Funded {
    #[topic]
    pub deal_id: u64,
    pub amount: i128,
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

/// SHA-256 of the deal terms with the first byte cleared (canonical BN254 scalar). Mirrors `src/binding.ts`.
pub fn offer_binding(
    env: &Env,
    contract: &Address,
    deal_id: u64,
    seller: &Address,
    buyer: &Address,
    token: &Address,
    amount: i128,
    claim_deadline: u32,
) -> BytesN<32> {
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

fn load(env: &Env, deal_id: u64) -> Result<Deal, Error> {
    env.storage().persistent().get(&DataKey::Deal(deal_id)).ok_or(Error::DealNotFound)
}

fn save(env: &Env, deal_id: u64, deal: &Deal) {
    env.storage().persistent().set(&DataKey::Deal(deal_id), deal);
}

#[contract]
pub struct ZkcpEscrow;

#[contractimpl]
impl ZkcpEscrow {
    /// Agency locks `amount` once the ZKCP proof verifies for these exact terms.
    #[allow(clippy::too_many_arguments)]
    pub fn fund(
        env: Env,
        buyer: Address,
        deal_id: u64,
        seller: Address,
        token: Address,
        amount: i128,
        claim_deadline: u32,
        offer: Offer,
        proof: Groth16Proof,
    ) -> Result<(), Error> {
        buyer.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if buyer == seller {
            return Err(Error::SameParty);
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
        let binding = offer_binding(&env, &this, deal_id, &seller, &buyer, &token, amount, claim_deadline);
        let public: [BytesN<32>; vk::N_PUBLIC] = [
            offer.orig_commitment.clone(),
            offer.preview_commitment.clone(),
            offer.ct_commitment.clone(),
            offer.key_lock.clone(),
            offer.buyer_pk_x.clone(),
            offer.buyer_pk_y.clone(),
            offer.eph_pk_x.clone(),
            offer.eph_pk_y.clone(),
            binding,
        ];
        if !groth16::verify_with_vk(&env, &vk::FIXED_VK, &proof, &public)? {
            return Err(Error::InvalidProof);
        }

        env.storage().persistent().set(&DataKey::KeyLock(offer.key_lock.clone()), &deal_id);
        save(
            &env,
            deal_id,
            &Deal { buyer: buyer.clone(), seller, token: token.clone(), amount, claim_deadline, offer, state: DealState::Funded, key_secret: None },
        );
        // A failing transfer (e.g. insufficient balance) reverts every write above.
        token::Client::new(&env, &token).transfer(&buyer, &this, &amount);
        Funded { deal_id, amount }.publish(&env);
        Ok(())
    }

    /// Permissionless: whoever presents the hash-lock preimage before the deadline pays the seller.
    pub fn claim(env: Env, deal_id: u64, key_secret: BytesN<32>) -> Result<(), Error> {
        let mut deal = load(&env, deal_id)?;
        if deal.state != DealState::Funded {
            return Err(Error::NotFunded);
        }
        if env.ledger().sequence() > deal.claim_deadline {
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

    /// Permissionless: after the deadline an unclaimed escrow returns to the agency.
    pub fn refund(env: Env, deal_id: u64) -> Result<(), Error> {
        let mut deal = load(&env, deal_id)?;
        if deal.state != DealState::Funded {
            return Err(Error::NotFunded);
        }
        if env.ledger().sequence() <= deal.claim_deadline {
            return Err(Error::ClaimWindowOpen);
        }
        deal.state = DealState::Refunded;
        save(&env, deal_id, &deal);
        token::Client::new(&env, &deal.token).transfer(&env.current_contract_address(), &deal.buyer, &deal.amount);
        Refunded { deal_id, amount: deal.amount }.publish(&env);
        Ok(())
    }

    pub fn get_deal(env: Env, deal_id: u64) -> Option<Deal> {
        env.storage().persistent().get(&DataKey::Deal(deal_id))
    }

    pub fn vk_sha256(env: Env) -> BytesN<32> {
        BytesN::from_array(&env, &vk::VK_SHA256)
    }
}

#[cfg(test)]
mod test;
