#![no_std]
//! BellRelease — shipped Wasm escrow for Soroban contracts & SCF milestones (ML-DSA-65, CAP-87).
//! Frozen interface: see `CONTRACTS.md` v1.1 at the repository root.

use soroban_sdk::{
    address_payload::AddressPayload, contract, contracterror, contractevent, contractimpl,
    contracttype, token, Address, Bytes, BytesN, Env,
};

/// FIPS 204 context of the studio delivery note (*bon de livraison*).
pub const CTX_DELIVER: &[u8] = b"bellrelease:deliver:v1";
/// FIPS 204 context of the client acceptance receipt (*PV de recette*).
pub const CTX_ACCEPT: &[u8] = b"bellrelease:accept:v1";
/// FIPS 204 context of the client dispute notice (*contestation*).
pub const CTX_REJECT: &[u8] = b"bellrelease:reject:v1";

pub const MAX_DEADLINE_LEDGERS: u32 = 650_000;
pub const MAX_REVIEW_LEDGERS: u32 = 172_800;
pub const TTL_MARGIN_LEDGERS: u32 = 17_280 * 7;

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

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum BellReleaseError {
    InvalidAmount = 1,
    InvalidDeadline = 2,
    InvalidParties = 3,
    DealAlreadyExists = 4,
    DealNotFound = 5,
    InvalidState = 6,
    DeadlinePassed = 7,
    DeadlineNotReached = 8,
    HashMismatch = 9,
}

#[contracttype]
enum DataKey {
    Deal(BytesN<32>),
}

#[contractevent(data_format = "vec")]
pub struct DealCreated {
    #[topic]
    pub deal_id: BytesN<32>,
    #[topic]
    pub buyer: Address,
    pub seller: Address,
    pub amount: i128,
    pub delivery_deadline: u32,
}

#[contractevent(data_format = "vec")]
pub struct DealDelivered {
    #[topic]
    pub deal_id: BytesN<32>,
    pub file_hash: BytesN<32>,
    pub review_deadline: u32,
}

#[contractevent(data_format = "vec")]
pub struct DealReleased {
    #[topic]
    pub deal_id: BytesN<32>,
    pub seller: Address,
    pub amount: i128,
}

#[contractevent(data_format = "vec")]
pub struct DealClaimed {
    #[topic]
    pub deal_id: BytesN<32>,
    pub seller: Address,
    pub amount: i128,
}

#[contractevent(data_format = "vec")]
pub struct DealRefunded {
    #[topic]
    pub deal_id: BytesN<32>,
    pub buyer: Address,
    pub amount: i128,
}

#[contractevent(data_format = "vec")]
pub struct DealDisputed {
    #[topic]
    pub deal_id: BytesN<32>,
    pub file_hash: BytesN<32>,
}

/// `network_id || contract_id || deal_id || file_hash` (128 bytes).
fn canonical_msg(env: &Env, deal_id: &BytesN<32>, file_hash: &BytesN<32>) -> Bytes {
    let contract_id = match env.current_contract_address().to_payload() {
        Some(AddressPayload::ContractIdHash(h)) => h,
        _ => unreachable!(),
    };
    let mut msg = Bytes::from_array(env, &env.ledger().network_id().to_array());
    msg.append(&contract_id.into());
    msg.append(&deal_id.clone().into());
    msg.append(&file_hash.clone().into());
    msg
}

fn verify(
    env: &Env,
    pk: &BytesN<1952>,
    deal_id: &BytesN<32>,
    file_hash: &BytesN<32>,
    sig: &BytesN<3309>,
    ctx: &[u8],
) {
    env.crypto().ml_dsa_65_verify(
        pk,
        &canonical_msg(env, deal_id, file_hash),
        sig,
        &Bytes::from_slice(env, ctx),
    );
}

fn load(env: &Env, deal_id: &BytesN<32>) -> Result<Deal, BellReleaseError> {
    env.storage()
        .persistent()
        .get(&DataKey::Deal(deal_id.clone()))
        .ok_or(BellReleaseError::DealNotFound)
}

/// Stores the deal and keeps it alive until `TTL_MARGIN_LEDGERS` past its latest deadline.
fn save(env: &Env, deal: &Deal) {
    let key = DataKey::Deal(deal.deal_id.clone());
    let latest = deal
        .delivery_deadline
        .max(deal.review_deadline.unwrap_or(0));
    let extend_to = latest
        .saturating_add(TTL_MARGIN_LEDGERS)
        .saturating_sub(env.ledger().sequence());
    let storage = env.storage().persistent();
    storage.set(&key, deal);
    storage.extend_ttl(&key, extend_to, extend_to);
}

fn pay_out(env: &Env, deal: &Deal, to: &Address) {
    token::Client::new(env, &deal.token).transfer(
        &env.current_contract_address(),
        to,
        &deal.amount,
    );
}

#[contract]
pub struct BellRelease;

#[contractimpl]
impl BellRelease {
    #[allow(clippy::too_many_arguments)]
    pub fn create_deal(
        env: Env,
        deal_id: BytesN<32>,
        buyer: Address,
        seller: Address,
        token: Address,
        amount: i128,
        seller_pq_pk: BytesN<1952>,
        buyer_pq_pk: BytesN<1952>,
        delivery_deadline: u32,
        review_window_ledgers: u32,
    ) -> Result<Deal, BellReleaseError> {
        buyer.require_auth();
        let now = env.ledger().sequence();
        if amount <= 0 {
            return Err(BellReleaseError::InvalidAmount);
        }
        if delivery_deadline <= now
            || delivery_deadline > now.saturating_add(MAX_DEADLINE_LEDGERS)
            || review_window_ledgers == 0
            || review_window_ledgers > MAX_REVIEW_LEDGERS
        {
            return Err(BellReleaseError::InvalidDeadline);
        }
        if buyer == seller || seller_pq_pk == buyer_pq_pk {
            return Err(BellReleaseError::InvalidParties);
        }
        if env
            .storage()
            .persistent()
            .has(&DataKey::Deal(deal_id.clone()))
        {
            return Err(BellReleaseError::DealAlreadyExists);
        }

        let deal = Deal {
            deal_id: deal_id.clone(),
            buyer: buyer.clone(),
            seller: seller.clone(),
            token: token.clone(),
            amount,
            seller_pq_pk,
            buyer_pq_pk,
            delivery_deadline,
            review_window_ledgers,
            review_deadline: None,
            status: DealStatus::Funded,
            delivered_hash: None,
            delivered_sig: None,
        };
        save(&env, &deal);
        token::Client::new(&env, &token).transfer(&buyer, env.current_contract_address(), &amount);
        DealCreated {
            deal_id,
            buyer,
            seller,
            amount,
            delivery_deadline,
        }
        .publish(&env);
        Ok(deal)
    }

    pub fn deliver(
        env: Env,
        deal_id: BytesN<32>,
        file_hash: BytesN<32>,
        seller_pq_sig: BytesN<3309>,
    ) -> Result<Deal, BellReleaseError> {
        let mut deal = load(&env, &deal_id)?;
        if deal.status != DealStatus::Funded {
            return Err(BellReleaseError::InvalidState);
        }
        let now = env.ledger().sequence();
        if now > deal.delivery_deadline {
            return Err(BellReleaseError::DeadlinePassed);
        }
        verify(
            &env,
            &deal.seller_pq_pk,
            &deal_id,
            &file_hash,
            &seller_pq_sig,
            CTX_DELIVER,
        );

        let review_deadline = now.saturating_add(deal.review_window_ledgers);
        deal.status = DealStatus::Delivered;
        deal.delivered_hash = Some(file_hash.clone());
        deal.delivered_sig = Some(seller_pq_sig);
        deal.review_deadline = Some(review_deadline);
        save(&env, &deal);
        DealDelivered {
            deal_id,
            file_hash,
            review_deadline,
        }
        .publish(&env);
        Ok(deal)
    }

    pub fn release(
        env: Env,
        deal_id: BytesN<32>,
        file_hash: BytesN<32>,
        buyer_pq_sig: BytesN<3309>,
    ) -> Result<Deal, BellReleaseError> {
        let mut deal = load(&env, &deal_id)?;
        if deal.status != DealStatus::Delivered && deal.status != DealStatus::Disputed {
            return Err(BellReleaseError::InvalidState);
        }
        if deal.delivered_hash.as_ref() != Some(&file_hash) {
            return Err(BellReleaseError::HashMismatch);
        }
        verify(
            &env,
            &deal.buyer_pq_pk,
            &deal_id,
            &file_hash,
            &buyer_pq_sig,
            CTX_ACCEPT,
        );

        deal.status = DealStatus::Released;
        save(&env, &deal);
        pay_out(&env, &deal, &deal.seller);
        DealReleased {
            deal_id,
            seller: deal.seller.clone(),
            amount: deal.amount,
        }
        .publish(&env);
        Ok(deal)
    }

    pub fn contest(
        env: Env,
        deal_id: BytesN<32>,
        file_hash: BytesN<32>,
        buyer_pq_sig: BytesN<3309>,
    ) -> Result<Deal, BellReleaseError> {
        let mut deal = load(&env, &deal_id)?;
        let review_deadline = match (deal.status, deal.review_deadline) {
            (DealStatus::Delivered, Some(d)) => d,
            _ => return Err(BellReleaseError::InvalidState),
        };
        if env.ledger().sequence() > review_deadline {
            return Err(BellReleaseError::DeadlinePassed);
        }
        if deal.delivered_hash.as_ref() != Some(&file_hash) {
            return Err(BellReleaseError::HashMismatch);
        }
        verify(
            &env,
            &deal.buyer_pq_pk,
            &deal_id,
            &file_hash,
            &buyer_pq_sig,
            CTX_REJECT,
        );

        deal.status = DealStatus::Disputed;
        save(&env, &deal);
        DealDisputed { deal_id, file_hash }.publish(&env);
        Ok(deal)
    }

    pub fn claim(env: Env, deal_id: BytesN<32>) -> Result<Deal, BellReleaseError> {
        let mut deal = load(&env, &deal_id)?;
        let review_deadline = match (deal.status, deal.review_deadline) {
            (DealStatus::Delivered, Some(d)) => d,
            _ => return Err(BellReleaseError::InvalidState),
        };
        if env.ledger().sequence() <= review_deadline {
            return Err(BellReleaseError::DeadlineNotReached);
        }

        deal.status = DealStatus::Released;
        save(&env, &deal);
        pay_out(&env, &deal, &deal.seller);
        DealClaimed {
            deal_id,
            seller: deal.seller.clone(),
            amount: deal.amount,
        }
        .publish(&env);
        Ok(deal)
    }

    pub fn refund(env: Env, deal_id: BytesN<32>) -> Result<Deal, BellReleaseError> {
        let mut deal = load(&env, &deal_id)?;
        if deal.status != DealStatus::Funded {
            return Err(BellReleaseError::InvalidState);
        }
        if env.ledger().sequence() <= deal.delivery_deadline {
            return Err(BellReleaseError::DeadlineNotReached);
        }

        deal.status = DealStatus::Refunded;
        save(&env, &deal);
        pay_out(&env, &deal, &deal.buyer);
        DealRefunded {
            deal_id,
            buyer: deal.buyer.clone(),
            amount: deal.amount,
        }
        .publish(&env);
        Ok(deal)
    }

    /// Read-only CAP-87 check: a tampered `file_hash` fails inside `ml_dsa_65_verify`.
    pub fn verify_delivery(
        env: Env,
        deal_id: BytesN<32>,
        file_hash: BytesN<32>,
    ) -> Result<(), BellReleaseError> {
        let deal = load(&env, &deal_id)?;
        let sig = deal.delivered_sig.ok_or(BellReleaseError::InvalidState)?;
        verify(
            &env,
            &deal.seller_pq_pk,
            &deal_id,
            &file_hash,
            &sig,
            CTX_DELIVER,
        );
        Ok(())
    }

    pub fn get_deal(env: Env, deal_id: BytesN<32>) -> Result<Deal, BellReleaseError> {
        load(&env, &deal_id)
    }
}

#[cfg(test)]
mod test;
