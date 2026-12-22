#![no_std]
//! BellRelease Delivery — Atomic payment and irrevocable key-withdrawal entitlement
//! bound to an on-chain verified Groth16 preview proof, PNG hash, authenticated ciphertext,
//! recipient, and independent verifying key custodian.
//!
//! Security boundary:
//! - NO decryption key (CEK) or decryptable key envelope is ever submitted to or stored
//!   on this contract. Only a 32-byte salted SHA-256 `envelope_commitment` is pinned.
//! - `pay_and_grant_key_right` atomically transfers `token` from `buyer` to `seller` and
//!   records an irrevocable `KeyEntitlement` for `buyer`. If payment fails, the entire
//!   Soroban invocation reverts and no entitlement is recorded.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, vec, Address,
    BytesN, Env, IntoVal, InvokeError, Symbol, Val,
};

pub const MAX_EXPIRY_LEDGERS: u32 = 650_000;
pub const TTL_MARGIN_LEDGERS: u32 = 17_280 * 7;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Groth16Proof {
    pub a: BytesN<64>,
    pub b: BytesN<128>,
    pub c: BytesN<64>,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum DeliveryStatus {
    OfferOpen = 1,
    CustodyAttested = 2,
    PaidAndEntitled = 3,
    Cancelled = 4,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KeyEntitlement {
    pub recipient: Address,
    pub buyer_kem_pk_sha256: BytesN<32>,
    pub ciphertext_sha256: BytesN<32>,
    pub envelope_commitment: BytesN<32>,
    pub granted_ledger: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DeliveryDeal {
    pub deal_id: BytesN<32>,
    pub seller: Address,
    pub buyer: Address,
    pub custodian: Address,
    pub token: Address,
    pub amount: i128,
    pub zk_verifier: Address,
    pub orig_commitment: BytesN<32>,
    pub preview_commitment: BytesN<32>,
    pub png_sha256: BytesN<32>,
    pub ciphertext_sha256: BytesN<32>,
    pub buyer_kem_pk_sha256: BytesN<32>,
    pub zk_verified: bool,
    pub expiry_ledger: u32,
    pub status: DeliveryStatus,
    pub envelope_commitment: Option<BytesN<32>>,
    pub attested_ledger: Option<u32>,
    pub paid_ledger: Option<u32>,
    pub entitled: bool,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum DeliveryError {
    InvalidAmount = 1,
    InvalidDeadline = 2,
    InvalidParties = 3,
    DealAlreadyExists = 4,
    DealNotFound = 5,
    InvalidState = 6,
    DealExpired = 7,
    UnauthorizedBuyer = 8,
    UnauthorizedCustodian = 9,
    InvalidZkProof = 10,
    CiphertextMismatch = 11,
    EnvelopeCommitmentMismatch = 12,
    PngHashMismatch = 13,
    InvalidHash = 14,
    UnauthorizedCaller = 15,
    NotEntitled = 16,
}

#[contracttype]
enum DataKey {
    Deal(BytesN<32>),
    Entitlement(BytesN<32>),
}

#[contractevent(data_format = "vec")]
pub struct DeliveryOfferCreated {
    #[topic]
    pub deal_id: BytesN<32>,
    #[topic]
    pub seller: Address,
    pub buyer: Address,
    pub custodian: Address,
    pub amount: i128,
    pub orig_commitment: BytesN<32>,
    pub preview_commitment: BytesN<32>,
    pub png_sha256: BytesN<32>,
    pub ciphertext_sha256: BytesN<32>,
}

#[contractevent(data_format = "vec")]
pub struct CustodyAttested {
    #[topic]
    pub deal_id: BytesN<32>,
    #[topic]
    pub custodian: Address,
    pub envelope_commitment: BytesN<32>,
    pub attested_ledger: u32,
}

#[contractevent(data_format = "vec")]
pub struct KeyRightGranted {
    #[topic]
    pub deal_id: BytesN<32>,
    #[topic]
    pub buyer: Address,
    pub seller: Address,
    pub amount: i128,
    pub ciphertext_sha256: BytesN<32>,
    pub envelope_commitment: BytesN<32>,
    pub granted_ledger: u32,
}

#[contractevent(data_format = "vec")]
pub struct DeliveryCancelled {
    #[topic]
    pub deal_id: BytesN<32>,
    #[topic]
    pub caller: Address,
}

fn is_zero_hash(bytes: &BytesN<32>) -> bool {
    bytes.to_array() == [0u8; 32]
}

fn ttl_for(env: &Env, target_ledger: u32) -> u32 {
    target_ledger
        .saturating_add(TTL_MARGIN_LEDGERS)
        .saturating_sub(env.ledger().sequence())
        .max(TTL_MARGIN_LEDGERS)
}

fn load_deal(env: &Env, deal_id: &BytesN<32>) -> Result<DeliveryDeal, DeliveryError> {
    env.storage()
        .persistent()
        .get(&DataKey::Deal(deal_id.clone()))
        .ok_or(DeliveryError::DealNotFound)
}

fn save_deal(env: &Env, deal: &DeliveryDeal) {
    let key = DataKey::Deal(deal.deal_id.clone());
    let extend_to = ttl_for(env, deal.expiry_ledger);
    let storage = env.storage().persistent();
    storage.set(&key, deal);
    storage.extend_ttl(&key, extend_to, extend_to);
}

fn save_entitlement(env: &Env, deal: &DeliveryDeal, entitlement: &KeyEntitlement) {
    let key = DataKey::Entitlement(deal.deal_id.clone());
    let extend_to = ttl_for(env, deal.expiry_ledger);
    let storage = env.storage().persistent();
    storage.set(&key, entitlement);
    storage.extend_ttl(&key, extend_to, extend_to);
}

fn verify_zk_preview(
    env: &Env,
    zk_verifier: &Address,
    proof: &Groth16Proof,
    orig_commitment: &BytesN<32>,
    preview_commitment: &BytesN<32>,
) -> Result<(), DeliveryError> {
    let args: soroban_sdk::Vec<Val> = vec![
        env,
        proof.clone().into_val(env),
        orig_commitment.clone().into_val(env),
        preview_commitment.clone().into_val(env),
    ];
    let res = env.try_invoke_contract::<bool, InvokeError>(
        zk_verifier,
        &Symbol::new(env, "verify"),
        args,
    );
    match res {
        Ok(Ok(true)) => Ok(()),
        _ => Err(DeliveryError::InvalidZkProof),
    }
}

#[contract]
pub struct BellReleaseDelivery;

#[contractimpl]
impl BellReleaseDelivery {
    #[allow(clippy::too_many_arguments)]
    pub fn create_deal(
        env: Env,
        deal_id: BytesN<32>,
        seller: Address,
        buyer: Address,
        custodian: Address,
        token: Address,
        amount: i128,
        zk_verifier: Address,
        zk_proof: Groth16Proof,
        orig_commitment: BytesN<32>,
        preview_commitment: BytesN<32>,
        png_sha256: BytesN<32>,
        ciphertext_sha256: BytesN<32>,
        buyer_kem_pk_sha256: BytesN<32>,
        expiry_ledger: u32,
    ) -> Result<DeliveryDeal, DeliveryError> {
        seller.require_auth();
        let now = env.ledger().sequence();
        if amount <= 0 {
            return Err(DeliveryError::InvalidAmount);
        }
        if expiry_ledger <= now || expiry_ledger > now.saturating_add(MAX_EXPIRY_LEDGERS) {
            return Err(DeliveryError::InvalidDeadline);
        }
        if seller == buyer || seller == custodian || buyer == custodian {
            return Err(DeliveryError::InvalidParties);
        }
        if is_zero_hash(&orig_commitment)
            || is_zero_hash(&preview_commitment)
            || is_zero_hash(&png_sha256)
            || is_zero_hash(&ciphertext_sha256)
            || is_zero_hash(&buyer_kem_pk_sha256)
        {
            return Err(DeliveryError::InvalidHash);
        }
        if env
            .storage()
            .persistent()
            .has(&DataKey::Deal(deal_id.clone()))
        {
            return Err(DeliveryError::DealAlreadyExists);
        }

        verify_zk_preview(
            &env,
            &zk_verifier,
            &zk_proof,
            &orig_commitment,
            &preview_commitment,
        )?;

        let deal = DeliveryDeal {
            deal_id: deal_id.clone(),
            seller: seller.clone(),
            buyer: buyer.clone(),
            custodian: custodian.clone(),
            token,
            amount,
            zk_verifier,
            orig_commitment: orig_commitment.clone(),
            preview_commitment: preview_commitment.clone(),
            png_sha256: png_sha256.clone(),
            ciphertext_sha256: ciphertext_sha256.clone(),
            buyer_kem_pk_sha256,
            zk_verified: true,
            expiry_ledger,
            status: DeliveryStatus::OfferOpen,
            envelope_commitment: None,
            attested_ledger: None,
            paid_ledger: None,
            entitled: false,
        };
        save_deal(&env, &deal);

        DeliveryOfferCreated {
            deal_id,
            seller,
            buyer,
            custodian,
            amount,
            orig_commitment,
            preview_commitment,
            png_sha256,
            ciphertext_sha256,
        }
        .publish(&env);

        Ok(deal)
    }

    pub fn attest_custody(
        env: Env,
        deal_id: BytesN<32>,
        custodian: Address,
        expected_png_sha256: BytesN<32>,
        expected_ciphertext_sha256: BytesN<32>,
        envelope_commitment: BytesN<32>,
    ) -> Result<DeliveryDeal, DeliveryError> {
        let mut deal = load_deal(&env, &deal_id)?;
        if custodian != deal.custodian {
            return Err(DeliveryError::UnauthorizedCustodian);
        }
        custodian.require_auth();
        if deal.status != DeliveryStatus::OfferOpen {
            return Err(DeliveryError::InvalidState);
        }
        let now = env.ledger().sequence();
        if now > deal.expiry_ledger {
            return Err(DeliveryError::DealExpired);
        }
        if expected_png_sha256 != deal.png_sha256 {
            return Err(DeliveryError::PngHashMismatch);
        }
        if expected_ciphertext_sha256 != deal.ciphertext_sha256 {
            return Err(DeliveryError::CiphertextMismatch);
        }
        if is_zero_hash(&envelope_commitment) {
            return Err(DeliveryError::InvalidHash);
        }

        deal.status = DeliveryStatus::CustodyAttested;
        deal.envelope_commitment = Some(envelope_commitment.clone());
        deal.attested_ledger = Some(now);
        save_deal(&env, &deal);

        CustodyAttested {
            deal_id,
            custodian,
            envelope_commitment,
            attested_ledger: now,
        }
        .publish(&env);

        Ok(deal)
    }

    /// Atomically transfers `deal.amount` of `deal.token` from `deal.buyer` to `deal.seller`
    /// and records an irrevocable `KeyEntitlement` for `deal.buyer`.
    /// If the token transfer fails (e.g., insufficient balance), Soroban reverts all state
    /// writes and events. No decryption key or envelope ever enters this transaction.
    pub fn pay_and_grant_key_right(
        env: Env,
        deal_id: BytesN<32>,
        payer: Address,
        expected_ciphertext_sha256: BytesN<32>,
        expected_envelope_commitment: BytesN<32>,
    ) -> Result<DeliveryDeal, DeliveryError> {
        let mut deal = load_deal(&env, &deal_id)?;
        if deal.status != DeliveryStatus::CustodyAttested {
            return Err(DeliveryError::InvalidState);
        }
        let now = env.ledger().sequence();
        if now > deal.expiry_ledger {
            return Err(DeliveryError::DealExpired);
        }
        if payer != deal.buyer {
            return Err(DeliveryError::UnauthorizedBuyer);
        }
        payer.require_auth();
        if expected_ciphertext_sha256 != deal.ciphertext_sha256 {
            return Err(DeliveryError::CiphertextMismatch);
        }
        if deal.envelope_commitment.as_ref() != Some(&expected_envelope_commitment) {
            return Err(DeliveryError::EnvelopeCommitmentMismatch);
        }

        let entitlement = KeyEntitlement {
            recipient: deal.buyer.clone(),
            buyer_kem_pk_sha256: deal.buyer_kem_pk_sha256.clone(),
            ciphertext_sha256: deal.ciphertext_sha256.clone(),
            envelope_commitment: expected_envelope_commitment.clone(),
            granted_ledger: now,
        };

        deal.status = DeliveryStatus::PaidAndEntitled;
        deal.paid_ledger = Some(now);
        deal.entitled = true;
        save_deal(&env, &deal);
        save_entitlement(&env, &deal, &entitlement);

        token::Client::new(&env, &deal.token).transfer(&deal.buyer, &deal.seller, &deal.amount);

        KeyRightGranted {
            deal_id,
            buyer: deal.buyer.clone(),
            seller: deal.seller.clone(),
            amount: deal.amount,
            ciphertext_sha256: deal.ciphertext_sha256.clone(),
            envelope_commitment: expected_envelope_commitment,
            granted_ledger: now,
        }
        .publish(&env);

        Ok(deal)
    }

    pub fn cancel_deal(
        env: Env,
        deal_id: BytesN<32>,
        caller: Address,
    ) -> Result<DeliveryDeal, DeliveryError> {
        let mut deal = load_deal(&env, &deal_id)?;
        if deal.status != DeliveryStatus::OfferOpen
            && deal.status != DeliveryStatus::CustodyAttested
        {
            return Err(DeliveryError::InvalidState);
        }
        let now = env.ledger().sequence();
        let allowed = caller == deal.seller
            || caller == deal.buyer
            || (caller == deal.custodian && now > deal.expiry_ledger);
        if !allowed {
            return Err(DeliveryError::UnauthorizedCaller);
        }
        caller.require_auth();

        deal.status = DeliveryStatus::Cancelled;
        save_deal(&env, &deal);

        DeliveryCancelled { deal_id, caller }.publish(&env);
        Ok(deal)
    }

    pub fn get_deal(env: Env, deal_id: BytesN<32>) -> Result<DeliveryDeal, DeliveryError> {
        load_deal(&env, &deal_id)
    }

    pub fn get_entitlement(env: Env, deal_id: BytesN<32>) -> Result<KeyEntitlement, DeliveryError> {
        let deal = load_deal(&env, &deal_id)?;
        if !deal.entitled || deal.status != DeliveryStatus::PaidAndEntitled {
            return Err(DeliveryError::NotEntitled);
        }
        env.storage()
            .persistent()
            .get(&DataKey::Entitlement(deal_id))
            .ok_or(DeliveryError::NotEntitled)
    }

    pub fn is_entitled(env: Env, deal_id: BytesN<32>, requester: Address) -> bool {
        let Ok(deal) = load_deal(&env, &deal_id) else {
            return false;
        };
        if !deal.entitled || deal.status != DeliveryStatus::PaidAndEntitled {
            return false;
        }
        match env
            .storage()
            .persistent()
            .get::<DataKey, KeyEntitlement>(&DataKey::Entitlement(deal_id))
        {
            Some(ent) => ent.recipient == requester,
            None => false,
        }
    }
}

#[cfg(test)]
mod test;
