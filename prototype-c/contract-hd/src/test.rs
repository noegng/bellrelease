extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Events as _, Ledger as _, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    Address, Bytes, BytesN, Env, IntoVal, String, TryFromVal,
};
use std::string::String as StdString;

const SCENARIO: &str = include_str!("../../fixtures/scenario.json");
const REVEAL: &str = include_str!("../../fixtures/claim-reveal.json");
const HD_VKEY: &[u8] = include_bytes!("../../fixtures/hd-vkey.json");
/// SHA-256("Test SDF Network ; September 2015"): what `env.ledger().network_id()` returns on testnet.
const TESTNET_ID: &str = "cee0302d59844d32bdca915c8203dd44b33fbb7edc19051ea37abedf28ecd472";
/// `saleBinding(networkId(testnet), offerBinding(scenario), 32 × 0x07)` computed by `src/hd/sale.ts`.
const SALE_VECTOR: &str = "0092eee60940181fae215c2ab6ceceacff9e52a666d4194d0dc1883f6ad66ef0";

fn json(s: &str) -> serde_json::Value {
    serde_json::from_str(s).unwrap()
}

fn fr(env: &Env, decimal: &str) -> BytesN<32> {
    let mut v = [0u8; 32];
    for ch in decimal.bytes() {
        let mut carry = (ch - b'0') as u32;
        for byte in v.iter_mut().rev() {
            let x = (*byte as u32) * 10 + carry;
            *byte = (x & 0xff) as u8;
            carry = x >> 8;
        }
    }
    BytesN::from_array(env, &v)
}

fn hex32(s: &str) -> [u8; 32] {
    core::array::from_fn(|i| u8::from_str_radix(&s[2 * i..2 * i + 2], 16).unwrap())
}

fn addr(env: &Env, s: &serde_json::Value) -> Address {
    Address::from_string(&String::from_str(env, s.as_str().unwrap()))
}

struct Setup {
    env: Env,
    client: ZkcpHdEscrowClient<'static>,
    token: TokenClient<'static>,
    contract: Address,
    buyer: Address,
    seller: Address,
    deal_id: u64,
    amount: i128,
    deadline: u32,
    offer: HdOffer,
    key_secret: BytesN<32>,
}

/// Scenario of the 128×72 escrow (same terms, same addresses), testnet network id, HD offer of 225 tiles
/// whose release lock is Poseidon of the committed (public) key secret.
fn setup() -> Setup {
    let env = Env::default();
    env.mock_all_auths();
    let sc = json(SCENARIO);
    env.ledger().set_sequence_number(sc["fundLedger"].as_u64().unwrap() as u32);
    let contract = addr(&env, &sc["contract"]);
    env.register_at(&contract, ZkcpHdEscrow, ());
    let sac = env.register_stellar_asset_contract_v2(addr(&env, &sc["tokenAdmin"]));
    assert_eq!(sac.address(), addr(&env, &sc["token"]));
    let buyer = addr(&env, &sc["buyer"]);
    StellarAssetClient::new(&env, &sac.address()).mint(&buyer, &1_000_000_000);
    // After the token: the scenario's SAC address was derived under the default test network id.
    env.ledger().set_network_id(hex32(TESTNET_ID));
    let key_secret = fr(&env, json(REVEAL)["keySecret"].as_str().unwrap());
    Setup {
        client: ZkcpHdEscrowClient::new(&env, &contract),
        token: TokenClient::new(&env, &sac.address()),
        contract,
        buyer,
        seller: addr(&env, &sc["seller"]),
        deal_id: sc["dealId"].as_u64().unwrap(),
        amount: sc["amount"].as_str().unwrap().parse().unwrap(),
        deadline: sc["claimDeadlineLedger"].as_u64().unwrap() as u32,
        offer: HdOffer { key_lock: poseidon1(&env, &key_secret), manifest_root: BytesN::from_array(&env, &[7; 32]), tile_count: 225 },
        key_secret,
        env,
    }
}

impl Setup {
    fn try_fund_with(&self, deal_id: u64, seller: &Address, amount: i128, deadline: u32, offer: &HdOffer) -> Result<BytesN<32>, Error> {
        match self.client.try_fund_hd(&self.buyer, &deal_id, seller, &self.token.address, &amount, &deadline, offer) {
            Ok(Ok(b)) => Ok(b),
            Err(Ok(e)) => Err(e),
            other => panic!("unexpected host failure: {other:?}"),
        }
    }
    fn try_fund_offer(&self, offer: &HdOffer) -> Result<BytesN<32>, Error> {
        self.try_fund_with(self.deal_id, &self.seller, self.amount, self.deadline, offer)
    }
    fn fund(&self) -> BytesN<32> {
        self.try_fund_offer(&self.offer).unwrap()
    }
    fn try_claim(&self, key: &BytesN<32>) -> Result<(), Error> {
        self.client.try_claim(&self.deal_id, key).map_err(|e| e.unwrap()).map(|r| r.unwrap())
    }
    fn try_refund(&self) -> Result<(), Error> {
        self.client.try_refund(&self.deal_id).map_err(|e| e.unwrap()).map(|r| r.unwrap())
    }
    fn try_lock(&self) -> Result<(), Error> {
        self.client.try_lock_claim(&self.deal_id).map_err(|e| e.unwrap()).map(|r| r.map(|_| ()).unwrap())
    }
    fn deal(&self) -> HdDeal {
        self.client.get_deal(&self.deal_id).unwrap()
    }
    fn balances(&self) -> (i128, i128, i128) {
        (self.token.balance(&self.buyer), self.token.balance(&self.contract), self.token.balance(&self.seller))
    }
    fn at_ledger(&self, seq: u32) {
        self.env.ledger().set_sequence_number(seq);
    }
    const START: (i128, i128, i128) = (1_000_000_000, 0, 0);
}

// ---------------------------------------------------------------- shared vectors

#[test]
fn sale_binding_matches_typescript_vector_on_testnet() {
    let s = setup();
    let terms = offer_binding(&s.env, &s.contract, s.deal_id, &s.seller, &s.buyer, &s.token.address, s.amount, s.deadline);
    assert_eq!(sale_binding(&s.env, &terms, &s.offer.manifest_root).to_array(), hex32(SALE_VECTOR));
}

#[test]
fn hd_vk_sha256_is_the_committed_tile_verification_key() {
    let s = setup();
    assert_eq!(s.client.hd_vk_sha256().to_array(), s.env.crypto().sha256(&Bytes::from_slice(&s.env, HD_VKEY)).to_array());
}

#[test]
fn host_poseidon_matches_circomlib_poseidon1() {
    let env = Env::default();
    assert_eq!(poseidon1(&env, &fr(&env, "1")), fr(&env, "18586133768512220936620570745912940619677854269274689475585506675881198879027"));
}

// ---------------------------------------------------------------- binding of the payment to the verified offer

#[test]
fn fund_hd_returns_and_stores_the_sale_binding_then_claim_pays_the_seller() {
    let s = setup();
    s.env.cost_estimate().budget().reset_default();
    let binding = s.fund();
    let fund_cpu = s.env.cost_estimate().budget().cpu_instruction_cost();
    assert_eq!(binding.to_array(), hex32(SALE_VECTOR));
    let d = s.deal();
    assert_eq!((d.state, d.offer.clone(), d.sale_binding.clone(), d.key_secret.clone()), (DealState::Funded, s.offer.clone(), binding, None));
    assert_eq!(s.balances(), (1_000_000_000 - s.amount, s.amount, 0));

    s.env.cost_estimate().budget().reset_default();
    s.client.claim(&s.deal_id, &s.key_secret);
    let claim_cpu = s.env.cost_estimate().budget().cpu_instruction_cost();
    assert_eq!(s.balances(), (1_000_000_000 - s.amount, 0, s.amount));
    assert_eq!(s.deal().state, DealState::Claimed);
    assert_eq!(s.deal().key_secret, Some(s.key_secret.clone()));
    std::println!("MEASURE fund_hd cpu={fund_cpu} | claim cpu={claim_cpu}");
}

#[test]
fn sale_binding_changes_with_the_network_the_terms_and_the_manifest() {
    let s = setup();
    let terms = offer_binding(&s.env, &s.contract, s.deal_id, &s.seller, &s.buyer, &s.token.address, s.amount, s.deadline);
    let on_testnet = sale_binding(&s.env, &terms, &s.offer.manifest_root);
    let other_terms = offer_binding(&s.env, &s.contract, s.deal_id + 1, &s.seller, &s.buyer, &s.token.address, s.amount, s.deadline);
    assert_ne!(sale_binding(&s.env, &other_terms, &s.offer.manifest_root), on_testnet);
    assert_ne!(sale_binding(&s.env, &terms, &BytesN::from_array(&s.env, &[8; 32])), on_testnet);
    let other_contract = Address::generate(&s.env);
    let elsewhere = offer_binding(&s.env, &other_contract, s.deal_id, &s.seller, &s.buyer, &s.token.address, s.amount, s.deadline);
    assert_ne!(sale_binding(&s.env, &elsewhere, &s.offer.manifest_root), on_testnet);
    // Same call on another network (the mainnet passphrase's id): the proofs made for testnet no longer match.
    s.env.ledger().set_network_id(hex32("7ac33997544e3175d266bd022439b22cdb16508c01163f26e5cb2a3e1045a979"));
    assert_ne!(s.fund(), on_testnet);
}

#[test]
fn reuse_across_sales_is_refused_without_moving_funds() {
    let s = setup();
    s.fund();
    let after = s.balances();
    // Same deal id, even with another offer.
    let other = HdOffer { key_lock: poseidon1(&s.env, &fr(&s.env, "5")), ..s.offer.clone() };
    assert_eq!(s.try_fund_offer(&other), Err(Error::DealExists));
    // Same release secret on another deal: one secret pays at most once.
    assert_eq!(s.try_fund_with(s.deal_id + 1, &s.seller, s.amount, s.deadline, &s.offer), Err(Error::KeyLockUsed));
    // ... even after the first deal was paid.
    s.client.claim(&s.deal_id, &s.key_secret);
    assert_eq!(s.try_fund_with(s.deal_id + 1, &s.seller, s.amount, s.deadline, &s.offer), Err(Error::KeyLockUsed));
    assert_eq!(s.balances().0, after.0);
}

#[test]
fn invalid_parameters_are_rejected() {
    let s = setup();
    let o = &s.offer;
    assert_eq!(s.try_fund_with(s.deal_id, &s.seller, 0, s.deadline, o), Err(Error::InvalidAmount));
    assert_eq!(s.try_fund_with(s.deal_id, &s.seller, -1, s.deadline, o), Err(Error::InvalidAmount));
    assert_eq!(s.try_fund_with(s.deal_id, &s.buyer, s.amount, s.deadline, o), Err(Error::SameParty));
    assert_eq!(s.try_fund_offer(&HdOffer { tile_count: 0, ..o.clone() }), Err(Error::NoTiles));
    let r = BytesN::from_array(&s.env, &BN254_FR_MODULUS_BE);
    assert_eq!(s.try_fund_offer(&HdOffer { key_lock: r, ..o.clone() }), Err(Error::NonCanonicalInput));
    let now = s.env.ledger().sequence();
    assert_eq!(s.try_fund_with(s.deal_id, &s.seller, s.amount, now + MIN_CLAIM_WINDOW - 1, o), Err(Error::DeadlineTooSoon));
    assert!(s.try_fund_with(s.deal_id, &s.seller, s.amount, now + MIN_CLAIM_WINDOW, o).is_ok());
}

#[test]
fn fund_hd_requires_the_agency_signature() {
    let s = setup();
    s.env.set_auths(&[]);
    let r = s.client.try_fund_hd(&s.buyer, &s.deal_id, &s.seller, &s.token.address, &s.amount, &s.deadline, &s.offer);
    assert!(matches!(r, Err(Err(_))), "host auth failure expected, got {r:?}");
    assert!(s.client.get_deal(&s.deal_id).is_none());
    assert_eq!(s.balances(), Setup::START);
}

#[test]
fn failed_payment_reverts_everything() {
    let s = setup();
    assert!(s.client.try_fund_hd(&s.buyer, &s.deal_id, &s.seller, &s.token.address, &2_000_000_000, &s.deadline, &s.offer).is_err());
    assert!(s.client.get_deal(&s.deal_id).is_none());
    assert_eq!(s.balances(), Setup::START);
    s.fund(); // the release lock was not consumed by the failed call
}

// ---------------------------------------------------------------- claim, lock and refund (same rules as the 128×72 escrow)

#[test]
fn wrong_or_non_canonical_key_cannot_claim() {
    let s = setup();
    s.fund();
    assert_eq!(s.try_claim(&fr(&s.env, "42")), Err(Error::WrongKey));
    assert_eq!(s.try_claim(&BytesN::from_array(&s.env, &BN254_FR_MODULUS_BE)), Err(Error::NonCanonicalInput));
    assert_eq!(s.balances(), (1_000_000_000 - s.amount, s.amount, 0));
}

#[test]
fn refund_only_after_the_deadline_and_never_twice_and_the_key_stays_private() {
    let s = setup();
    s.fund();
    s.at_ledger(s.deadline);
    assert_eq!(s.try_refund(), Err(Error::ClaimWindowOpen));
    s.at_ledger(s.deadline + 1);
    s.client.refund(&s.deal_id);
    assert_eq!(s.balances(), Setup::START);
    assert_eq!((s.deal().state, s.deal().key_secret), (DealState::Refunded, None));
    assert_eq!(s.try_refund(), Err(Error::NotFunded));
    assert_eq!(s.try_claim(&s.key_secret), Err(Error::NotFunded));
    assert_eq!(s.try_lock(), Err(Error::NotFunded));
}

#[test]
fn lock_freezes_refund_so_a_reveal_after_the_claim_deadline_still_pays() {
    let s = setup();
    s.fund();
    s.at_ledger(s.deadline);
    s.client.lock_claim(&s.deal_id);
    let reveal = s.deal().reveal_deadline.unwrap();
    assert_eq!(reveal, s.deadline + REVEAL_WINDOW);
    assert_eq!(s.try_lock(), Err(Error::NotFunded));
    s.at_ledger(reveal);
    assert_eq!(s.try_refund(), Err(Error::ClaimWindowOpen));
    s.client.claim(&s.deal_id, &s.key_secret);
    assert_eq!(s.balances(), (1_000_000_000 - s.amount, 0, s.amount));
    assert_eq!(s.try_claim(&s.key_secret), Err(Error::NotFunded));
    assert_eq!(s.try_refund(), Err(Error::NotFunded));
}

#[test]
fn locked_deal_without_reveal_is_refunded_after_the_reveal_window() {
    let s = setup();
    s.fund();
    s.client.lock_claim(&s.deal_id);
    let reveal = s.deal().reveal_deadline.unwrap();
    s.at_ledger(reveal + 1);
    assert_eq!(s.try_claim(&s.key_secret), Err(Error::ClaimWindowClosed));
    s.client.refund(&s.deal_id);
    assert_eq!(s.balances(), Setup::START);
}

#[test]
fn lock_is_refused_after_the_claim_deadline_and_requires_the_seller() {
    let s = setup();
    s.fund();
    s.at_ledger(s.deadline + 1);
    assert_eq!(s.try_lock(), Err(Error::ClaimWindowClosed));
    let s = setup();
    s.fund();
    s.env.set_auths(&[]);
    assert!(matches!(s.client.try_lock_claim(&s.deal_id), Err(Err(_))));
    assert_eq!(s.deal().state, DealState::Funded);
}

#[test]
fn events_carry_the_sale_binding_and_the_released_key() {
    let s = setup();
    let binding = s.fund();
    let funded = s.env.events().all().events().last().unwrap().clone();
    s.client.claim(&s.deal_id, &s.key_secret);
    let claimed = s.env.events().all().events().last().unwrap().clone();
    let show = |e: &soroban_sdk::xdr::ContractEvent| StdString::from(std::format!("{e:?}"));
    assert!(show(&funded).contains("funded_hd"));
    assert!(show(&claimed).contains("claimed"));
    assert_eq!(s.deal().sale_binding, binding);
}

#[test]
fn lock_and_refund_publish_their_events() {
    let s = setup();
    s.fund();
    let last = || StdString::from(std::format!("{:?}", s.env.events().all().events().last().unwrap()));
    s.client.lock_claim(&s.deal_id);
    assert!(last().contains("claim_locked"));
    s.at_ledger(s.deal().reveal_deadline.unwrap() + 1);
    s.client.refund(&s.deal_id);
    assert!(last().contains("refunded"));
}

#[test]
fn published_windows_are_the_ones_the_documentation_states() {
    assert_eq!((MIN_CLAIM_WINDOW, REVEAL_WINDOW), (120, 720));
}

#[test]
fn lock_is_authorized_by_the_seller_and_never_by_the_agency() {
    let s = setup();
    s.fund();
    let args = (s.deal_id,).into_val(&s.env);
    let invoke = MockAuthInvoke { contract: &s.contract, fn_name: "lock_claim", args, sub_invokes: &[] };
    s.env.mock_auths(&[MockAuth { address: &s.buyer, invoke: &invoke }]);
    assert!(matches!(s.client.try_lock_claim(&s.deal_id), Err(Err(_))));
    assert_eq!(s.deal().state, DealState::Funded);
    s.env.mock_auths(&[MockAuth { address: &s.seller, invoke: &invoke }]);
    s.client.lock_claim(&s.deal_id);
    assert_eq!(s.deal().state, DealState::ClaimLocked);
}

#[test]
fn locking_a_far_deadline_brings_it_closer() {
    // Known limit of the deployed code, avoided off chain by `sellerStep` (src/seller.ts).
    let s = setup();
    let now = s.env.ledger().sequence();
    let far = now + 10 * REVEAL_WINDOW;
    s.try_fund_with(s.deal_id, &s.seller, s.amount, far, &s.offer).unwrap();
    s.client.lock_claim(&s.deal_id);
    assert_eq!(s.deal().reveal_deadline, Some(now + REVEAL_WINDOW));
}

#[test]
fn claimed_event_publishes_the_release_key() {
    let s = setup();
    s.fund();
    s.client.claim(&s.deal_id, &s.key_secret);
    let event = s.env.events().all().events().last().unwrap().clone();
    let soroban_sdk::xdr::ContractEventBody::V0(body) = event.body;
    let data = soroban_sdk::Val::try_from_val(&s.env, &body.data).unwrap();
    assert_eq!(BytesN::<32>::try_from_val(&s.env, &data).unwrap(), s.key_secret);
}
