extern crate std;

use super::*;
use soroban_sdk::{
    contracterror,
    testutils::{Address as _, Ledger},
    token::{Client as TokenClient, StellarAssetClient},
    Address, BytesN, Env,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
enum MockZkError {
    BadInput = 1,
}

#[contract]
struct MockZkVerifier;

#[contractimpl]
impl MockZkVerifier {
    pub fn verify(
        _env: Env,
        proof: Groth16Proof,
        orig_commitment: BytesN<32>,
        preview_commitment: BytesN<32>,
    ) -> Result<bool, MockZkError> {
        let a = proof.a.to_array();
        if a[0] == 0xff {
            return Err(MockZkError::BadInput);
        }
        Ok(a[0] == 0x11 && orig_commitment.to_array()[0] == 0x1e && preview_commitment.to_array()[0] == 0x22)
    }
}

struct Fixture {
    env: Env,
    client: BellReleaseDeliveryClient<'static>,
    token: Address,
    zk_verifier: Address,
    seller: Address,
    buyer: Address,
    custodian: Address,
    other: Address,
    deal_id: BytesN<32>,
    orig_commitment: BytesN<32>,
    preview_commitment: BytesN<32>,
    png_sha256: BytesN<32>,
    ciphertext_sha256: BytesN<32>,
    buyer_kem_pk_sha256: BytesN<32>,
    envelope_commitment: BytesN<32>,
    amount: i128,
    expiry_ledger: u32,
}

fn valid_proof(env: &Env) -> Groth16Proof {
    let mut a = [0u8; 64];
    a[0] = 0x11;
    Groth16Proof {
        a: BytesN::from_array(env, &a),
        b: BytesN::from_array(env, &[0x22; 128]),
        c: BytesN::from_array(env, &[0x33; 64]),
    }
}

fn setup() -> Fixture {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| l.sequence_number = 100);

    let contract_id = env.register(BellReleaseDelivery, ());
    let client = BellReleaseDeliveryClient::new(&env, &contract_id);
    let zk_verifier = env.register(MockZkVerifier, ());

    let token_admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(token_admin);
    let token = sac.address();
    let seller = Address::generate(&env);
    let buyer = Address::generate(&env);
    let custodian = Address::generate(&env);
    let other = Address::generate(&env);

    let amount = 100_000_000i128;
    StellarAssetClient::new(&env, &token).mint(&buyer, &(amount * 5));
    StellarAssetClient::new(&env, &token).mint(&other, &(amount * 5));

    Fixture {
        client,
        token,
        zk_verifier,
        seller,
        buyer,
        custodian,
        other,
        deal_id: BytesN::from_array(&env, &[0xaa; 32]),
        orig_commitment: BytesN::from_array(&env, &[0x1e; 32]),
        preview_commitment: BytesN::from_array(&env, &[0x22; 32]),
        png_sha256: BytesN::from_array(&env, &[0x4a; 32]),
        ciphertext_sha256: BytesN::from_array(&env, &[0x5b; 32]),
        buyer_kem_pk_sha256: BytesN::from_array(&env, &[0x6c; 32]),
        envelope_commitment: BytesN::from_array(&env, &[0x7d; 32]),
        amount,
        expiry_ledger: 1_000,
        env,
    }
}

impl Fixture {
    fn create_default_deal(&self) -> DeliveryDeal {
        self.client.create_deal(
            &self.deal_id,
            &self.seller,
            &self.buyer,
            &self.custodian,
            &self.token,
            &self.amount,
            &self.zk_verifier,
            &valid_proof(&self.env),
            &self.orig_commitment,
            &self.preview_commitment,
            &self.png_sha256,
            &self.ciphertext_sha256,
            &self.buyer_kem_pk_sha256,
            &self.expiry_ledger,
        )
    }

    fn attest_default(&self) -> DeliveryDeal {
        self.client.attest_custody(
            &self.deal_id,
            &self.custodian,
            &self.png_sha256,
            &self.ciphertext_sha256,
            &self.envelope_commitment,
        )
    }

    fn balance(&self, who: &Address) -> i128 {
        TokenClient::new(&self.env, &self.token).balance(who)
    }
}

#[test]
fn nominal_create_attest_pay_and_grant_key_right() {
    let f = setup();
    let seller_before = f.balance(&f.seller);
    let buyer_before = f.balance(&f.buyer);

    let created = f.create_default_deal();
    assert_eq!(created.status, DeliveryStatus::OfferOpen);
    assert!(created.zk_verified);
    assert_eq!(created.envelope_commitment, None);
    assert!(!created.entitled);
    assert!(!f.client.is_entitled(&f.deal_id, &f.buyer));
    assert_eq!(f.client.try_get_entitlement(&f.deal_id), Err(Ok(DeliveryError::NotEntitled)));

    let attested = f.attest_default();
    assert_eq!(attested.status, DeliveryStatus::CustodyAttested);
    assert_eq!(attested.envelope_commitment, Some(f.envelope_commitment.clone()));
    assert_eq!(attested.attested_ledger, Some(100));
    assert!(!attested.entitled);
    assert!(!f.client.is_entitled(&f.deal_id, &f.buyer));
    assert_eq!(f.client.try_get_entitlement(&f.deal_id), Err(Ok(DeliveryError::NotEntitled)));
    assert_eq!(f.balance(&f.seller), seller_before);
    assert_eq!(f.balance(&f.buyer), buyer_before);

    f.env.ledger().with_mut(|l| l.sequence_number = 105);
    let paid = f.client.pay_and_grant_key_right(
        &f.deal_id,
        &f.buyer,
        &f.ciphertext_sha256,
        &f.envelope_commitment,
    );
    assert_eq!(paid.status, DeliveryStatus::PaidAndEntitled);
    assert_eq!(paid.paid_ledger, Some(105));
    assert!(paid.entitled);
    assert_eq!(f.balance(&f.seller), seller_before + f.amount);
    assert_eq!(f.balance(&f.buyer), buyer_before - f.amount);

    let ent = f.client.get_entitlement(&f.deal_id);
    assert_eq!(ent.recipient, f.buyer);
    assert_eq!(ent.buyer_kem_pk_sha256, f.buyer_kem_pk_sha256);
    assert_eq!(ent.ciphertext_sha256, f.ciphertext_sha256);
    assert_eq!(ent.envelope_commitment, f.envelope_commitment);
    assert_eq!(ent.granted_ledger, 105);

    assert!(f.client.is_entitled(&f.deal_id, &f.buyer));
    assert!(!f.client.is_entitled(&f.deal_id, &f.other));
    assert!(!f.client.is_entitled(&f.deal_id, &f.seller));
}

#[test]
fn zk_proof_false_or_error_rejects_deal_creation() {
    let f = setup();
    let bad_orig = BytesN::from_array(&f.env, &[0x2d; 32]);
    let res = f.client.try_create_deal(
        &f.deal_id,
        &f.seller,
        &f.buyer,
        &f.custodian,
        &f.token,
        &f.amount,
        &f.zk_verifier,
        &valid_proof(&f.env),
        &bad_orig,
        &f.preview_commitment,
        &f.png_sha256,
        &f.ciphertext_sha256,
        &f.buyer_kem_pk_sha256,
        &f.expiry_ledger,
    );
    assert_eq!(res, Err(Ok(DeliveryError::InvalidZkProof)));
    assert_eq!(f.client.try_get_deal(&f.deal_id), Err(Ok(DeliveryError::DealNotFound)));

    let mut err_proof = valid_proof(&f.env);
    let mut a = [0u8; 64];
    a[0] = 0xff;
    err_proof.a = BytesN::from_array(&f.env, &a);
    let res_err = f.client.try_create_deal(
        &f.deal_id,
        &f.seller,
        &f.buyer,
        &f.custodian,
        &f.token,
        &f.amount,
        &f.zk_verifier,
        &err_proof,
        &f.orig_commitment,
        &f.preview_commitment,
        &f.png_sha256,
        &f.ciphertext_sha256,
        &f.buyer_kem_pk_sha256,
        &f.expiry_ledger,
    );
    assert_eq!(res_err, Err(Ok(DeliveryError::InvalidZkProof)));
}

#[test]
fn rejects_invalid_deal_parameters_and_duplicate_id() {
    let f = setup();
    let zero = BytesN::from_array(&f.env, &[0u8; 32]);

    // Zero or negative amount
    assert_eq!(
        f.client.try_create_deal(
            &f.deal_id, &f.seller, &f.buyer, &f.custodian, &f.token, &0,
            &f.zk_verifier, &valid_proof(&f.env), &f.orig_commitment, &f.preview_commitment,
            &f.png_sha256, &f.ciphertext_sha256, &f.buyer_kem_pk_sha256, &f.expiry_ledger,
        ),
        Err(Ok(DeliveryError::InvalidAmount))
    );

    // Expired or too-far deadline
    assert_eq!(
        f.client.try_create_deal(
            &f.deal_id, &f.seller, &f.buyer, &f.custodian, &f.token, &f.amount,
            &f.zk_verifier, &valid_proof(&f.env), &f.orig_commitment, &f.preview_commitment,
            &f.png_sha256, &f.ciphertext_sha256, &f.buyer_kem_pk_sha256, &100,
        ),
        Err(Ok(DeliveryError::InvalidDeadline))
    );
    assert_eq!(
        f.client.try_create_deal(
            &f.deal_id, &f.seller, &f.buyer, &f.custodian, &f.token, &f.amount,
            &f.zk_verifier, &valid_proof(&f.env), &f.orig_commitment, &f.preview_commitment,
            &f.png_sha256, &f.ciphertext_sha256, &f.buyer_kem_pk_sha256, &(100 + MAX_EXPIRY_LEDGERS + 1),
        ),
        Err(Ok(DeliveryError::InvalidDeadline))
    );

    // Colluding/duplicate parties
    for (s, b, c) in [
        (&f.seller, &f.seller, &f.custodian),
        (&f.seller, &f.buyer, &f.seller),
        (&f.seller, &f.buyer, &f.buyer),
    ] {
        assert_eq!(
            f.client.try_create_deal(
                &f.deal_id, s, b, c, &f.token, &f.amount,
                &f.zk_verifier, &valid_proof(&f.env), &f.orig_commitment, &f.preview_commitment,
                &f.png_sha256, &f.ciphertext_sha256, &f.buyer_kem_pk_sha256, &f.expiry_ledger,
            ),
            Err(Ok(DeliveryError::InvalidParties))
        );
    }

    // Zero hashes rejected
    assert_eq!(
        f.client.try_create_deal(
            &f.deal_id, &f.seller, &f.buyer, &f.custodian, &f.token, &f.amount,
            &f.zk_verifier, &valid_proof(&f.env), &f.orig_commitment, &f.preview_commitment,
            &zero, &f.ciphertext_sha256, &f.buyer_kem_pk_sha256, &f.expiry_ledger,
        ),
        Err(Ok(DeliveryError::InvalidHash))
    );

    // Duplicate deal_id rejected
    f.create_default_deal();
    assert_eq!(
        f.client.try_create_deal(
            &f.deal_id, &f.seller, &f.buyer, &f.custodian, &f.token, &f.amount,
            &f.zk_verifier, &valid_proof(&f.env), &f.orig_commitment, &f.preview_commitment,
            &f.png_sha256, &f.ciphertext_sha256, &f.buyer_kem_pk_sha256, &f.expiry_ledger,
        ),
        Err(Ok(DeliveryError::DealAlreadyExists))
    );
}

#[test]
fn cannot_pay_before_custody_attestation() {
    let f = setup();
    f.create_default_deal();
    let res = f.client.try_pay_and_grant_key_right(
        &f.deal_id,
        &f.buyer,
        &f.ciphertext_sha256,
        &f.envelope_commitment,
    );
    assert_eq!(res, Err(Ok(DeliveryError::InvalidState)));
    assert!(!f.client.is_entitled(&f.deal_id, &f.buyer));
}

#[test]
fn attest_custody_checks_custodian_hashes_and_non_zero_commitment() {
    let f = setup();
    f.create_default_deal();
    let wrong = BytesN::from_array(&f.env, &[0x99; 32]);
    let zero = BytesN::from_array(&f.env, &[0u8; 32]);

    assert_eq!(
        f.client.try_attest_custody(
            &f.deal_id, &f.other, &f.png_sha256, &f.ciphertext_sha256, &f.envelope_commitment
        ),
        Err(Ok(DeliveryError::UnauthorizedCustodian))
    );
    assert_eq!(
        f.client.try_attest_custody(
            &f.deal_id, &f.custodian, &wrong, &f.ciphertext_sha256, &f.envelope_commitment
        ),
        Err(Ok(DeliveryError::PngHashMismatch))
    );
    assert_eq!(
        f.client.try_attest_custody(
            &f.deal_id, &f.custodian, &f.png_sha256, &wrong, &f.envelope_commitment
        ),
        Err(Ok(DeliveryError::CiphertextMismatch))
    );
    assert_eq!(
        f.client.try_attest_custody(
            &f.deal_id, &f.custodian, &f.png_sha256, &f.ciphertext_sha256, &zero
        ),
        Err(Ok(DeliveryError::InvalidHash))
    );

    f.attest_default();
    // Replay attest_custody rejected
    assert_eq!(
        f.client.try_attest_custody(
            &f.deal_id, &f.custodian, &f.png_sha256, &f.ciphertext_sha256, &f.envelope_commitment
        ),
        Err(Ok(DeliveryError::InvalidState))
    );
}

#[test]
fn wrong_buyer_and_hash_substitutions_rejected_at_payment() {
    let f = setup();
    f.create_default_deal();
    f.attest_default();
    let wrong = BytesN::from_array(&f.env, &[0x88; 32]);
    let seller_before = f.balance(&f.seller);
    let other_before = f.balance(&f.other);

    // Wrong buyer
    assert_eq!(
        f.client.try_pay_and_grant_key_right(
            &f.deal_id, &f.other, &f.ciphertext_sha256, &f.envelope_commitment
        ),
        Err(Ok(DeliveryError::UnauthorizedBuyer))
    );
    // Substituted ciphertext hash
    assert_eq!(
        f.client.try_pay_and_grant_key_right(
            &f.deal_id, &f.buyer, &wrong, &f.envelope_commitment
        ),
        Err(Ok(DeliveryError::CiphertextMismatch))
    );
    // Substituted envelope commitment
    assert_eq!(
        f.client.try_pay_and_grant_key_right(
            &f.deal_id, &f.buyer, &f.ciphertext_sha256, &wrong
        ),
        Err(Ok(DeliveryError::EnvelopeCommitmentMismatch))
    );

    assert_eq!(f.balance(&f.seller), seller_before);
    assert_eq!(f.balance(&f.other), other_before);
    assert!(!f.client.is_entitled(&f.deal_id, &f.buyer));
    assert!(!f.client.is_entitled(&f.deal_id, &f.other));
}

#[test]
fn failed_payment_reverts_atomically_without_granting_entitlement() {
    let f = setup();
    let broke_buyer = Address::generate(&f.env);
    StellarAssetClient::new(&f.env, &f.token).mint(&broke_buyer, &(f.amount - 1));

    let deal2_id = BytesN::from_array(&f.env, &[0xbb; 32]);
    f.client.create_deal(
        &deal2_id,
        &f.seller,
        &broke_buyer,
        &f.custodian,
        &f.token,
        &f.amount,
        &f.zk_verifier,
        &valid_proof(&f.env),
        &f.orig_commitment,
        &f.preview_commitment,
        &f.png_sha256,
        &f.ciphertext_sha256,
        &f.buyer_kem_pk_sha256,
        &f.expiry_ledger,
    );
    f.client.attest_custody(
        &deal2_id,
        &f.custodian,
        &f.png_sha256,
        &f.ciphertext_sha256,
        &f.envelope_commitment,
    );

    let seller_before = f.balance(&f.seller);
    let broke_before = f.balance(&broke_buyer);

    let res = f.client.try_pay_and_grant_key_right(
        &deal2_id,
        &broke_buyer,
        &f.ciphertext_sha256,
        &f.envelope_commitment,
    );
    assert!(res.is_err(), "insufficient balance must fail payment");

    // Atomic rollback: status must still be CustodyAttested, no entitlement, no balance change
    let deal = f.client.get_deal(&deal2_id);
    assert_eq!(deal.status, DeliveryStatus::CustodyAttested);
    assert!(!deal.entitled);
    assert_eq!(f.client.try_get_entitlement(&deal2_id), Err(Ok(DeliveryError::NotEntitled)));
    assert!(!f.client.is_entitled(&deal2_id, &broke_buyer));
    assert_eq!(f.balance(&f.seller), seller_before);
    assert_eq!(f.balance(&broke_buyer), broke_before);
}

#[test]
fn replay_payment_and_post_payment_cancel_are_rejected() {
    let f = setup();
    f.create_default_deal();
    f.attest_default();
    f.client.pay_and_grant_key_right(
        &f.deal_id,
        &f.buyer,
        &f.ciphertext_sha256,
        &f.envelope_commitment,
    );

    // Replay payment rejected
    assert_eq!(
        f.client.try_pay_and_grant_key_right(
            &f.deal_id, &f.buyer, &f.ciphertext_sha256, &f.envelope_commitment
        ),
        Err(Ok(DeliveryError::InvalidState))
    );

    // Irrevocable entitlement: neither seller, buyer nor custodian can cancel once paid
    for caller in [&f.seller, &f.buyer, &f.custodian] {
        assert_eq!(
            f.client.try_cancel_deal(&f.deal_id, caller),
            Err(Ok(DeliveryError::InvalidState))
        );
    }
    assert!(f.client.is_entitled(&f.deal_id, &f.buyer));
}

#[test]
fn cancel_and_expiry_rules_enforced() {
    let f = setup();
    f.create_default_deal();
    f.attest_default();

    // Random third party and custodian before expiry cannot cancel
    assert_eq!(
        f.client.try_cancel_deal(&f.deal_id, &f.other),
        Err(Ok(DeliveryError::UnauthorizedCaller))
    );
    assert_eq!(
        f.client.try_cancel_deal(&f.deal_id, &f.custodian),
        Err(Ok(DeliveryError::UnauthorizedCaller))
    );

    // Buyer cancels before payment
    let cancelled = f.client.cancel_deal(&f.deal_id, &f.buyer);
    assert_eq!(cancelled.status, DeliveryStatus::Cancelled);
    assert!(!f.client.is_entitled(&f.deal_id, &f.buyer));

    // Payment after cancel fails
    assert_eq!(
        f.client.try_pay_and_grant_key_right(
            &f.deal_id, &f.buyer, &f.ciphertext_sha256, &f.envelope_commitment
        ),
        Err(Ok(DeliveryError::InvalidState))
    );

    // Expiry blocks attest & pay, allows custodian cleanup cancel
    let deal_exp = BytesN::from_array(&f.env, &[0xcc; 32]);
    f.client.create_deal(
        &deal_exp, &f.seller, &f.buyer, &f.custodian, &f.token, &f.amount,
        &f.zk_verifier, &valid_proof(&f.env), &f.orig_commitment, &f.preview_commitment,
        &f.png_sha256, &f.ciphertext_sha256, &f.buyer_kem_pk_sha256, &f.expiry_ledger,
    );
    f.env.ledger().with_mut(|l| l.sequence_number = f.expiry_ledger + 1);
    assert_eq!(
        f.client.try_attest_custody(
            &deal_exp, &f.custodian, &f.png_sha256, &f.ciphertext_sha256, &f.envelope_commitment
        ),
        Err(Ok(DeliveryError::DealExpired))
    );
    let cleaned = f.client.cancel_deal(&deal_exp, &f.custodian);
    assert_eq!(cleaned.status, DeliveryStatus::Cancelled);
}

#[test]
fn strict_auth_requirements_verified() {
    let f = setup();
    f.create_default_deal();
    let auths = f.env.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(auths[0].0, f.seller);

    f.attest_default();
    let auths = f.env.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(auths[0].0, f.custodian);

    f.client.pay_and_grant_key_right(
        &f.deal_id,
        &f.buyer,
        &f.ciphertext_sha256,
        &f.envelope_commitment,
    );
    let auths = f.env.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(auths[0].0, f.buyer);
}

#[test]
fn expiry_blocks_payment_and_missing_deal_fails_cleanly() {
    let f = setup();
    let missing = BytesN::from_array(&f.env, &[0xde; 32]);
    assert_eq!(f.client.try_get_deal(&missing), Err(Ok(DeliveryError::DealNotFound)));
    assert_eq!(f.client.try_get_entitlement(&missing), Err(Ok(DeliveryError::DealNotFound)));
    assert!(!f.client.is_entitled(&missing, &f.buyer));
    assert_eq!(
        f.client.try_pay_and_grant_key_right(
            &missing, &f.buyer, &f.ciphertext_sha256, &f.envelope_commitment
        ),
        Err(Ok(DeliveryError::DealNotFound))
    );

    f.create_default_deal();
    f.attest_default();
    f.env.ledger().with_mut(|l| l.sequence_number = f.expiry_ledger + 1);
    assert_eq!(
        f.client.try_pay_and_grant_key_right(
            &f.deal_id, &f.buyer, &f.ciphertext_sha256, &f.envelope_commitment
        ),
        Err(Ok(DeliveryError::DealExpired))
    );
    assert!(!f.client.is_entitled(&f.deal_id, &f.buyer));
}

#[test]
fn seller_can_cancel_before_attestation_and_zero_hashes_rejected() {
    let f = setup();
    let zero = BytesN::from_array(&f.env, &[0u8; 32]);
    // Zero ciphertext_sha256 & buyer_kem_pk_sha256 rejected
    assert_eq!(
        f.client.try_create_deal(
            &f.deal_id, &f.seller, &f.buyer, &f.custodian, &f.token, &f.amount,
            &f.zk_verifier, &valid_proof(&f.env), &f.orig_commitment, &f.preview_commitment,
            &f.png_sha256, &zero, &f.buyer_kem_pk_sha256, &f.expiry_ledger,
        ),
        Err(Ok(DeliveryError::InvalidHash))
    );
    assert_eq!(
        f.client.try_create_deal(
            &f.deal_id, &f.seller, &f.buyer, &f.custodian, &f.token, &f.amount,
            &f.zk_verifier, &valid_proof(&f.env), &f.orig_commitment, &f.preview_commitment,
            &f.png_sha256, &f.ciphertext_sha256, &zero, &f.expiry_ledger,
        ),
        Err(Ok(DeliveryError::InvalidHash))
    );

    f.create_default_deal();
    let cancelled = f.client.cancel_deal(&f.deal_id, &f.seller);
    assert_eq!(cancelled.status, DeliveryStatus::Cancelled);
    assert_eq!(
        f.client.try_attest_custody(
            &f.deal_id, &f.custodian, &f.png_sha256, &f.ciphertext_sha256, &f.envelope_commitment
        ),
        Err(Ok(DeliveryError::InvalidState))
    );
}
