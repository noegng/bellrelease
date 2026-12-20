extern crate std;

use super::*;
use ml_dsa::{MlDsa65, SigningKey};
use soroban_sdk::{
    testutils::{storage::Persistent as _, Address as _, Ledger as _},
    token::{StellarAssetClient, TokenClient},
};
use std::vec::Vec;

const START: u32 = 1_000;
const DELIVERY_DEADLINE: u32 = START + 500;
const REVIEW_WINDOW: u32 = 300;
const AMOUNT: i128 = 100;
const SELLER_SEED: u8 = 1;
const BUYER_SEED: u8 = 2;
const DEAL: [u8; 32] = [7; 32];
const OTHER_DEAL: [u8; 32] = [8; 32];

struct Setup<'a> {
    env: Env,
    client: BellReleaseClient<'a>,
    token: TokenClient<'a>,
    buyer: Address,
    seller: Address,
    original_hash: BytesN<32>,
    tampered_hash: BytesN<32>,
}

fn signing_key(seed: u8) -> SigningKey<MlDsa65> {
    SigningKey::<MlDsa65>::from_seed(&[seed; 32].into())
}

fn pq_pk(env: &Env, seed: u8) -> BytesN<1952> {
    let vk = signing_key(seed).expanded_key().verifying_key().encode();
    BytesN::from_array(env, &vk.as_slice().try_into().unwrap())
}

/// Independent rebuild of the 128-byte canonical message from CONTRACTS.md.
fn message(env: &Env, contract: &Address, deal_id: &BytesN<32>, hash: &BytesN<32>) -> Vec<u8> {
    let Some(AddressPayload::ContractIdHash(contract_id)) = contract.to_payload() else {
        panic!("contract address expected");
    };
    let mut msg = Vec::new();
    msg.extend_from_slice(&env.ledger().network_id().to_array());
    msg.extend_from_slice(&contract_id.to_array());
    msg.extend_from_slice(&deal_id.to_array());
    msg.extend_from_slice(&hash.to_array());
    assert_eq!(msg.len(), 128);
    msg
}

fn sign(s: &Setup, seed: u8, deal_id: &BytesN<32>, hash: &BytesN<32>, ctx: &[u8]) -> BytesN<3309> {
    let msg = message(&s.env, &s.client.address, deal_id, hash);
    let sig = signing_key(seed)
        .expanded_key()
        .sign_deterministic(&msg, ctx)
        .unwrap()
        .encode();
    BytesN::from_array(&s.env, &sig.as_slice().try_into().unwrap())
}

fn id(env: &Env, raw: [u8; 32]) -> BytesN<32> {
    BytesN::from_array(env, &raw)
}

fn setup<'a>() -> Setup<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(START);

    let asset = env.register_stellar_asset_contract_v2(Address::generate(&env));
    let buyer = Address::generate(&env);
    let seller = Address::generate(&env);
    StellarAssetClient::new(&env, &asset.address()).mint(&buyer, &AMOUNT);

    let client = BellReleaseClient::new(&env, &env.register(BellRelease, ()));
    let token = TokenClient::new(&env, &asset.address());

    let original = Bytes::from_slice(&env, b"logo-final-v3.svg contents");
    let mut tampered = original.clone();
    tampered.set(0, original.get(0).unwrap() ^ 0x01);
    let original_hash: BytesN<32> = env.crypto().sha256(&original).into();
    let tampered_hash: BytesN<32> = env.crypto().sha256(&tampered).into();

    Setup {
        env,
        client,
        token,
        buyer,
        seller,
        original_hash,
        tampered_hash,
    }
}

fn create(s: &Setup, deal_id: [u8; 32], amount: i128) -> Deal {
    s.client.create_deal(
        &id(&s.env, deal_id),
        &s.buyer,
        &s.seller,
        &s.token.address,
        &amount,
        &pq_pk(&s.env, SELLER_SEED),
        &pq_pk(&s.env, BUYER_SEED),
        &DELIVERY_DEADLINE,
        &REVIEW_WINDOW,
    )
}

fn deliver_original(s: &Setup) -> Deal {
    let deal_id = id(&s.env, DEAL);
    let sig = sign(s, SELLER_SEED, &deal_id, &s.original_hash, CTX_DELIVER);
    s.client.deliver(&deal_id, &s.original_hash, &sig)
}

fn balances(s: &Setup) -> (i128, i128, i128) {
    (
        s.token.balance(&s.client.address),
        s.token.balance(&s.seller),
        s.token.balance(&s.buyer),
    )
}

fn set_ledger(s: &Setup, seq: u32) {
    s.env.ledger().set_sequence_number(seq);
}

// ---------- full scenario ----------

#[test]
fn full_scenario_tamper_deliver_verify_release_replay() {
    let s = setup();
    let deal_id = id(&s.env, DEAL);

    let deal = create(&s, DEAL, AMOUNT);
    assert_eq!(deal.status, DealStatus::Funded);
    assert_eq!(deal.review_deadline, None);
    assert_eq!(balances(&s), (100, 0, 0));

    // Seller signed the original file; submitting the 1-byte-tampered hash fails in ML-DSA-65.
    let seller_sig = sign(&s, SELLER_SEED, &deal_id, &s.original_hash, CTX_DELIVER);
    let tampered = s
        .client
        .try_deliver(&deal_id, &s.tampered_hash, &seller_sig);
    assert!(matches!(tampered, Err(Err(_))), "{tampered:?}");
    assert_eq!(balances(&s), (100, 0, 0));
    assert_eq!(s.client.get_deal(&deal_id).status, DealStatus::Funded);

    let deal = s.client.deliver(&deal_id, &s.original_hash, &seller_sig);
    assert_eq!(deal.status, DealStatus::Delivered);
    assert_eq!(deal.delivered_hash, Some(s.original_hash.clone()));
    assert_eq!(deal.delivered_sig, Some(seller_sig.clone()));
    assert_eq!(deal.review_deadline, Some(START + REVIEW_WINDOW));
    assert_eq!(balances(&s), (100, 0, 0));

    // CAP-87 verifier, no HashMismatch shortcut.
    assert_eq!(
        s.client.try_verify_delivery(&deal_id, &s.original_hash),
        Ok(Ok(()))
    );
    let tampered = s.client.try_verify_delivery(&deal_id, &s.tampered_hash);
    assert!(matches!(tampered, Err(Err(_))), "{tampered:?}");

    let buyer_sig = sign(&s, BUYER_SEED, &deal_id, &s.original_hash, CTX_ACCEPT);
    let deal = s.client.release(&deal_id, &s.original_hash, &buyer_sig);
    assert_eq!(deal.status, DealStatus::Released);
    assert_eq!(balances(&s), (0, 100, 0));

    // Replays.
    assert_eq!(
        s.client.try_release(&deal_id, &s.original_hash, &buyer_sig),
        Err(Ok(BellReleaseError::InvalidState))
    );
    set_ledger(&s, DELIVERY_DEADLINE + REVIEW_WINDOW + 10);
    assert_eq!(
        s.client.try_claim(&deal_id),
        Err(Ok(BellReleaseError::InvalidState))
    );
    assert_eq!(
        s.client.try_refund(&deal_id),
        Err(Ok(BellReleaseError::InvalidState))
    );
    assert_eq!(
        s.client
            .try_deliver(&deal_id, &s.original_hash, &seller_sig),
        Err(Ok(BellReleaseError::InvalidState))
    );
    assert_eq!(balances(&s), (0, 100, 0));
}

#[test]
fn deal_entry_ttl_covers_latest_deadline_plus_margin() {
    let s = setup();
    let key = DataKey::Deal(id(&s.env, DEAL));
    let live_until = |s: &Setup| {
        s.env.ledger().sequence()
            + s.env.as_contract(&s.client.address, || {
                s.env.storage().persistent().get_ttl(&key)
            })
    };

    create(&s, DEAL, AMOUNT);
    assert!(live_until(&s) >= DELIVERY_DEADLINE + TTL_MARGIN_LEDGERS);

    // Delivering at the deadline pushes the review deadline past it.
    set_ledger(&s, DELIVERY_DEADLINE);
    let review_deadline = deliver_original(&s).review_deadline.unwrap();
    assert!(review_deadline > DELIVERY_DEADLINE);
    assert!(live_until(&s) >= review_deadline + TTL_MARGIN_LEDGERS);
}

// ---------- Option A: claim ----------

#[test]
fn claim_fails_until_review_deadline_then_pays_seller_permissionlessly() {
    let s = setup();
    let deal_id = id(&s.env, DEAL);
    create(&s, DEAL, AMOUNT);
    let review_deadline = deliver_original(&s).review_deadline.unwrap();

    set_ledger(&s, review_deadline);
    assert_eq!(
        s.client.try_claim(&deal_id),
        Err(Ok(BellReleaseError::DeadlineNotReached))
    );
    assert_eq!(balances(&s), (100, 0, 0));

    set_ledger(&s, review_deadline + 1);
    s.env.set_auths(&[]); // no permission needed
    let deal = s.client.claim(&deal_id);
    assert_eq!(deal.status, DealStatus::Released);
    assert_eq!(balances(&s), (0, 100, 0));
}

#[test]
fn claim_from_funded_is_invalid_state() {
    let s = setup();
    create(&s, DEAL, AMOUNT);
    set_ledger(&s, DELIVERY_DEADLINE + REVIEW_WINDOW + 1);
    assert_eq!(
        s.client.try_claim(&id(&s.env, DEAL)),
        Err(Ok(BellReleaseError::InvalidState))
    );
    assert_eq!(balances(&s), (100, 0, 0));
}

// ---------- Option A: refund ----------

#[test]
fn refund_fails_until_delivery_deadline_then_refunds_buyer_permissionlessly() {
    let s = setup();
    let deal_id = id(&s.env, DEAL);
    create(&s, DEAL, AMOUNT);

    set_ledger(&s, DELIVERY_DEADLINE);
    assert_eq!(
        s.client.try_refund(&deal_id),
        Err(Ok(BellReleaseError::DeadlineNotReached))
    );
    assert_eq!(balances(&s), (100, 0, 0));

    set_ledger(&s, DELIVERY_DEADLINE + 1);
    s.env.set_auths(&[]);
    let deal = s.client.refund(&deal_id);
    assert_eq!(deal.status, DealStatus::Refunded);
    assert_eq!(balances(&s), (0, 0, 100));
}

#[test]
fn refund_after_delivery_is_invalid_state() {
    let s = setup();
    create(&s, DEAL, AMOUNT);
    deliver_original(&s);
    set_ledger(&s, DELIVERY_DEADLINE + REVIEW_WINDOW + 1);
    assert_eq!(
        s.client.try_refund(&id(&s.env, DEAL)),
        Err(Ok(BellReleaseError::InvalidState))
    );
    assert_eq!(balances(&s), (100, 0, 0));
}

// ---------- domain separation & anti-replay ----------

#[test]
fn deliver_signature_is_rejected_by_release() {
    let s = setup();
    let deal_id = id(&s.env, DEAL);
    create(&s, DEAL, AMOUNT);
    deliver_original(&s);

    // Seller's delivery note under CTX_DELIVER, and the buyer's key under the wrong context.
    let seller_sig = sign(&s, SELLER_SEED, &deal_id, &s.original_hash, CTX_DELIVER);
    let r = s
        .client
        .try_release(&deal_id, &s.original_hash, &seller_sig);
    assert!(matches!(r, Err(Err(_))), "{r:?}");
    let buyer_wrong_ctx = sign(&s, BUYER_SEED, &deal_id, &s.original_hash, CTX_DELIVER);
    let r = s
        .client
        .try_release(&deal_id, &s.original_hash, &buyer_wrong_ctx);
    assert!(matches!(r, Err(Err(_))), "{r:?}");
    assert_eq!(balances(&s), (100, 0, 0));
}

#[test]
fn accept_signature_is_rejected_by_deliver() {
    let s = setup();
    let deal_id = id(&s.env, DEAL);
    create(&s, DEAL, AMOUNT);
    let seller_wrong_ctx = sign(&s, SELLER_SEED, &deal_id, &s.original_hash, CTX_ACCEPT);
    let r = s
        .client
        .try_deliver(&deal_id, &s.original_hash, &seller_wrong_ctx);
    assert!(matches!(r, Err(Err(_))), "{r:?}");
    assert_eq!(s.client.get_deal(&deal_id).status, DealStatus::Funded);
}

#[test]
fn signature_for_one_deal_is_rejected_on_another() {
    let s = setup();
    StellarAssetClient::new(&s.env, &s.token.address).mint(&s.buyer, &AMOUNT);
    create(&s, DEAL, AMOUNT);
    create(&s, OTHER_DEAL, AMOUNT);
    let deal_id = id(&s.env, DEAL);
    let other_id = id(&s.env, OTHER_DEAL);

    let sig = sign(&s, SELLER_SEED, &deal_id, &s.original_hash, CTX_DELIVER);
    let r = s.client.try_deliver(&other_id, &s.original_hash, &sig);
    assert!(matches!(r, Err(Err(_))), "{r:?}");

    deliver_original(&s);
    let other_sig = sign(&s, SELLER_SEED, &other_id, &s.original_hash, CTX_DELIVER);
    s.client.deliver(&other_id, &s.original_hash, &other_sig);
    let buyer_sig = sign(&s, BUYER_SEED, &deal_id, &s.original_hash, CTX_ACCEPT);
    let r = s
        .client
        .try_release(&other_id, &s.original_hash, &buyer_sig);
    assert!(matches!(r, Err(Err(_))), "{r:?}");
    assert_eq!(balances(&s), (200, 0, 0));
}

#[test]
fn release_with_other_hash_is_hash_mismatch() {
    let s = setup();
    let deal_id = id(&s.env, DEAL);
    create(&s, DEAL, AMOUNT);
    deliver_original(&s);
    let sig = sign(&s, BUYER_SEED, &deal_id, &s.tampered_hash, CTX_ACCEPT);
    assert_eq!(
        s.client.try_release(&deal_id, &s.tampered_hash, &sig),
        Err(Ok(BellReleaseError::HashMismatch))
    );
    assert_eq!(balances(&s), (100, 0, 0));
}

#[test]
fn release_before_delivery_is_invalid_state() {
    let s = setup();
    let deal_id = id(&s.env, DEAL);
    create(&s, DEAL, AMOUNT);
    let sig = sign(&s, BUYER_SEED, &deal_id, &s.original_hash, CTX_ACCEPT);
    assert_eq!(
        s.client.try_release(&deal_id, &s.original_hash, &sig),
        Err(Ok(BellReleaseError::InvalidState))
    );
    assert_eq!(
        s.client.try_verify_delivery(&deal_id, &s.original_hash),
        Err(Ok(BellReleaseError::InvalidState))
    );
    assert_eq!(balances(&s), (100, 0, 0));
}

#[test]
fn deliver_after_deadline_is_deadline_passed() {
    let s = setup();
    let deal_id = id(&s.env, DEAL);
    create(&s, DEAL, AMOUNT);
    set_ledger(&s, DELIVERY_DEADLINE + 1);
    let sig = sign(&s, SELLER_SEED, &deal_id, &s.original_hash, CTX_DELIVER);
    assert_eq!(
        s.client.try_deliver(&deal_id, &s.original_hash, &sig),
        Err(Ok(BellReleaseError::DeadlinePassed))
    );
    // Delivery exactly at the deadline is still accepted.
    set_ledger(&s, DELIVERY_DEADLINE);
    assert_eq!(
        s.client.deliver(&deal_id, &s.original_hash, &sig).status,
        DealStatus::Delivered
    );
}

#[test]
fn unknown_deal_is_not_found_everywhere() {
    let s = setup();
    let deal_id = id(&s.env, DEAL);
    let sig = sign(&s, SELLER_SEED, &deal_id, &s.original_hash, CTX_DELIVER);
    let nf = Err(Ok(BellReleaseError::DealNotFound));
    assert_eq!(s.client.try_get_deal(&deal_id).map(|_| ()), nf);
    assert_eq!(
        s.client
            .try_deliver(&deal_id, &s.original_hash, &sig)
            .map(|_| ()),
        nf
    );
    assert_eq!(
        s.client
            .try_release(&deal_id, &s.original_hash, &sig)
            .map(|_| ()),
        nf
    );
    assert_eq!(s.client.try_claim(&deal_id).map(|_| ()), nf);
    assert_eq!(s.client.try_refund(&deal_id).map(|_| ()), nf);
    assert_eq!(
        s.client
            .try_verify_delivery(&deal_id, &s.original_hash)
            .map(|_| ()),
        nf
    );
}

// ---------- create_deal validation ----------

#[allow(clippy::too_many_arguments)]
fn try_create(
    s: &Setup,
    deal_id: [u8; 32],
    seller: &Address,
    amount: i128,
    seller_seed: u8,
    deadline: u32,
    window: u32,
) -> Result<(), BellReleaseError> {
    match s.client.try_create_deal(
        &id(&s.env, deal_id),
        &s.buyer,
        seller,
        &s.token.address,
        &amount,
        &pq_pk(&s.env, seller_seed),
        &pq_pk(&s.env, BUYER_SEED),
        &deadline,
        &window,
    ) {
        Ok(Ok(_)) => Ok(()),
        Err(Ok(e)) => Err(e),
        other => panic!("unexpected {other:?}"),
    }
}

#[test]
fn create_deal_rejects_invalid_amount() {
    let s = setup();
    for amount in [0, -1] {
        assert_eq!(
            try_create(
                &s,
                DEAL,
                &s.seller,
                amount,
                SELLER_SEED,
                DELIVERY_DEADLINE,
                REVIEW_WINDOW
            ),
            Err(BellReleaseError::InvalidAmount)
        );
    }
    assert_eq!(balances(&s), (0, 0, 100));
}

#[test]
fn create_deal_rejects_invalid_deadlines() {
    let s = setup();
    for (deadline, window) in [
        (START, REVIEW_WINDOW),
        (START - 1, REVIEW_WINDOW),
        (START + MAX_DEADLINE_LEDGERS + 1, REVIEW_WINDOW),
        (DELIVERY_DEADLINE, 0),
        (DELIVERY_DEADLINE, MAX_REVIEW_LEDGERS + 1),
    ] {
        assert_eq!(
            try_create(&s, DEAL, &s.seller, AMOUNT, SELLER_SEED, deadline, window),
            Err(BellReleaseError::InvalidDeadline),
            "deadline {deadline} window {window}"
        );
    }
    // Upper bounds are inclusive.
    assert_eq!(
        try_create(
            &s,
            DEAL,
            &s.seller,
            AMOUNT,
            SELLER_SEED,
            START + MAX_DEADLINE_LEDGERS,
            MAX_REVIEW_LEDGERS
        ),
        Ok(())
    );
}

#[test]
fn create_deal_rejects_invalid_parties() {
    let s = setup();
    assert_eq!(
        try_create(
            &s,
            DEAL,
            &s.buyer,
            AMOUNT,
            SELLER_SEED,
            DELIVERY_DEADLINE,
            REVIEW_WINDOW
        ),
        Err(BellReleaseError::InvalidParties)
    );
    assert_eq!(
        try_create(
            &s,
            DEAL,
            &s.seller,
            AMOUNT,
            BUYER_SEED,
            DELIVERY_DEADLINE,
            REVIEW_WINDOW
        ),
        Err(BellReleaseError::InvalidParties)
    );
    assert_eq!(balances(&s), (0, 0, 100));
}

#[test]
fn create_deal_rejects_reused_deal_id() {
    let s = setup();
    StellarAssetClient::new(&s.env, &s.token.address).mint(&s.buyer, &AMOUNT);
    create(&s, DEAL, AMOUNT);
    assert_eq!(
        try_create(
            &s,
            DEAL,
            &s.seller,
            AMOUNT,
            SELLER_SEED,
            DELIVERY_DEADLINE,
            REVIEW_WINDOW
        ),
        Err(BellReleaseError::DealAlreadyExists)
    );
    assert_eq!(balances(&s), (100, 0, 100));
}

#[test]
fn create_deal_requires_buyer_auth() {
    let s = setup();
    s.env.set_auths(&[]);
    let r = s.client.try_create_deal(
        &id(&s.env, DEAL),
        &s.buyer,
        &s.seller,
        &s.token.address,
        &AMOUNT,
        &pq_pk(&s.env, SELLER_SEED),
        &pq_pk(&s.env, BUYER_SEED),
        &DELIVERY_DEADLINE,
        &REVIEW_WINDOW,
    );
    assert!(matches!(r, Err(Err(_))), "{r:?}");
    assert_eq!(balances(&s), (0, 0, 100));
}

// ---------- contest (Disputed) ----------

#[test]
fn contest_blocks_claim_and_refund_but_allows_eventual_release() {
    let s = setup();
    create(&s, DEAL, AMOUNT);
    let deal = id(&s.env, DEAL);
    let deliver_sig = sign(&s, SELLER_SEED, &deal, &s.original_hash, CTX_DELIVER);
    s.client.deliver(&deal, &s.original_hash, &deliver_sig);

    // Buyer contests with ML-DSA-65 (CTX_REJECT) inside review window.
    let reject_sig = sign(&s, BUYER_SEED, &deal, &s.original_hash, CTX_REJECT);
    let disputed = s.client.contest(&deal, &s.original_hash, &reject_sig);
    assert_eq!(disputed.status, DealStatus::Disputed);
    assert_eq!(balances(&s), (100, 0, 0));

    // Past review_deadline and delivery_deadline: claim and refund are both blocked.
    s.env.ledger().set_sequence_number(DELIVERY_DEADLINE + 10);
    assert_eq!(
        s.client.try_claim(&deal),
        Err(Ok(BellReleaseError::InvalidState))
    );
    assert_eq!(
        s.client.try_refund(&deal),
        Err(Ok(BellReleaseError::InvalidState))
    );
    assert_eq!(balances(&s), (100, 0, 0));

    // Amicable resolution: buyer signs CTX_ACCEPT and releases funds to seller.
    let accept_sig = sign(&s, BUYER_SEED, &deal, &s.original_hash, CTX_ACCEPT);
    let released = s.client.release(&deal, &s.original_hash, &accept_sig);
    assert_eq!(released.status, DealStatus::Released);
    assert_eq!(balances(&s), (0, 100, 0));
}

#[test]
fn contest_rejects_wrong_context_and_after_review_deadline() {
    let s = setup();
    create(&s, DEAL, AMOUNT);
    let deal = id(&s.env, DEAL);
    let deliver_sig = sign(&s, SELLER_SEED, &deal, &s.original_hash, CTX_DELIVER);
    s.client.deliver(&deal, &s.original_hash, &deliver_sig);

    // Wrong domain context (CTX_ACCEPT instead of CTX_REJECT) fails in ml_dsa_65_verify.
    let accept_sig = sign(&s, BUYER_SEED, &deal, &s.original_hash, CTX_ACCEPT);
    let wrong_ctx = s.client.try_contest(&deal, &s.original_hash, &accept_sig);
    assert!(matches!(wrong_ctx, Err(Err(_))), "{wrong_ctx:?}");

    // Past review_deadline -> DeadlinePassed.
    s.env
        .ledger()
        .set_sequence_number(START + REVIEW_WINDOW + 1);
    let reject_sig = sign(&s, BUYER_SEED, &deal, &s.original_hash, CTX_REJECT);
    assert_eq!(
        s.client.try_contest(&deal, &s.original_hash, &reject_sig),
        Err(Ok(BellReleaseError::DeadlinePassed))
    );
    assert_eq!(balances(&s), (100, 0, 0));
}
