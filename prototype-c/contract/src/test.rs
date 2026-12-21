extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Events as _, Ledger as _},
    token::{StellarAssetClient, TokenClient},
    Address, BytesN, Env, String,
};
use std::string::{String as StdString, ToString};

const SCENARIO: &str = include_str!("../../fixtures/scenario.json");

/// Committed public offer (real proof) written by `pnpm e2e --write-fixture`.
fn fixture(name: &str) -> StdString {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures").join(name);
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e} (run `pnpm e2e --write-fixture`)", path.display()))
}
// Same value as `zk/contract` test `retouched_orig_commitment_returns_false` (0x2d80996a…d20b).
const RETOUCHED_ORIG_COMMITMENT: &str = "20581293439942695941564864692758523455637079522611358940486429777567380394507";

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

fn hex<const N: usize>(env: &Env, s: &str) -> BytesN<N> {
    let mut out = [0u8; N];
    for i in 0..N {
        out[i] = u8::from_str_radix(&s[2 * i..2 * i + 2], 16).unwrap();
    }
    BytesN::from_array(env, &out)
}

fn addr(env: &Env, s: &serde_json::Value) -> Address {
    Address::from_string(&String::from_str(env, s.as_str().unwrap()))
}

struct Setup {
    env: Env,
    client: ZkcpEscrowClient<'static>,
    token: TokenClient<'static>,
    contract: Address,
    buyer: Address,
    seller: Address,
    third_party: Address,
    deal_id: u64,
    amount: i128,
    deadline: u32,
    offer: Offer,
    proof: Groth16Proof,
    key_secret: BytesN<32>,
}

/// Loads an offer produced by `scripts/make-offer.ts` (public data only, plus the key secret that `claim` publishes).
fn setup_with(scenario: &str, offer_json: &str, reveal_json: &str) -> Setup {
    let env = Env::default();
    env.mock_all_auths();
    let sc = json(scenario);
    let of = json(offer_json);
    let s: std::vec::Vec<StdString> = of["publicSignals"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().into()).collect();
    assert_eq!(s.len(), vk::N_PUBLIC);
    env.ledger().set_sequence_number(sc["fundLedger"].as_u64().unwrap() as u32);

    let contract = addr(&env, &sc["contract"]);
    env.register_at(&contract, ZkcpEscrow, ());
    let sac = env.register_stellar_asset_contract_v2(addr(&env, &sc["tokenAdmin"]));
    assert_eq!(sac.address(), addr(&env, &sc["token"]), "scenario token must be the deterministic test SAC");
    let buyer = addr(&env, &sc["buyer"]);
    StellarAssetClient::new(&env, &sac.address()).mint(&buyer, &1_000_000_000);

    let p = &of["sorobanProof"];
    Setup {
        client: ZkcpEscrowClient::new(&env, &contract),
        token: TokenClient::new(&env, &sac.address()),
        contract,
        buyer,
        seller: addr(&env, &sc["seller"]),
        third_party: addr(&env, &sc["thirdParty"]),
        deal_id: sc["dealId"].as_u64().unwrap(),
        amount: sc["amount"].as_str().unwrap().parse().unwrap(),
        deadline: sc["claimDeadlineLedger"].as_u64().unwrap() as u32,
        offer: Offer {
            orig_commitment: fr(&env, &s[0]),
            preview_commitment: fr(&env, &s[1]),
            ct_commitment: fr(&env, &s[2]),
            key_lock: fr(&env, &s[3]),
            buyer_pk_x: fr(&env, &s[4]),
            buyer_pk_y: fr(&env, &s[5]),
            eph_pk_x: fr(&env, &s[6]),
            eph_pk_y: fr(&env, &s[7]),
        },
        proof: Groth16Proof { a: hex(&env, p["a"].as_str().unwrap()), b: hex(&env, p["b"].as_str().unwrap()), c: hex(&env, p["c"].as_str().unwrap()) },
        key_secret: fr(&env, json(reveal_json)["keySecret"].as_str().unwrap()),
        env,
    }
}

fn setup() -> Setup {
    setup_with(SCENARIO, &fixture("offer.json"), &fixture("claim-reveal.json"))
}

impl Setup {
    fn try_fund_with(&self, deal_id: u64, seller: &Address, amount: i128, deadline: u32, offer: &Offer, proof: &Groth16Proof) -> Result<(), Error> {
        match self.client.try_fund(&self.buyer, &deal_id, seller, &self.token.address, &amount, &deadline, offer, proof) {
            Ok(Ok(())) => Ok(()),
            Err(Ok(e)) => Err(e),
            other => panic!("unexpected host failure: {other:?}"),
        }
    }
    fn try_fund_offer(&self, offer: &Offer) -> Result<(), Error> {
        self.try_fund_with(self.deal_id, &self.seller, self.amount, self.deadline, offer, &self.proof)
    }
    fn fund(&self) {
        self.try_fund_offer(&self.offer).unwrap();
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
    fn state(&self) -> DealState {
        self.client.get_deal(&self.deal_id).unwrap().state
    }
    fn balances(&self) -> (i128, i128, i128) {
        (self.token.balance(&self.buyer), self.token.balance(&self.contract), self.token.balance(&self.seller))
    }
    fn at_ledger(&self, seq: u32) {
        self.env.ledger().set_sequence_number(seq);
    }
}

// ---------------------------------------------------------------- shared vectors

#[test]
fn host_poseidon_matches_circomlib_poseidon1() {
    let env = Env::default();
    // circomlibjs buildPoseidon()([1n])
    assert_eq!(
        poseidon1(&env, &fr(&env, "1")),
        fr(&env, "18586133768512220936620570745912940619677854269274689475585506675881198879027")
    );
}

#[test]
fn offer_binding_matches_typescript_vector() {
    let s = setup();
    let b = offer_binding(&s.env, &s.contract, s.deal_id, &s.seller, &s.buyer, &s.token.address, s.amount, s.deadline);
    assert_eq!(b, hex::<32>(&s.env, "00af43f611de62c8394f3b4d485c59dbda9a5e3a6013cba5f744c8b5de067a7f"));
}

#[test]
fn key_lock_of_fixture_is_poseidon_of_revealed_secret() {
    let s = setup();
    assert_eq!(poseidon1(&s.env, &s.key_secret), s.offer.key_lock);
}

// ---------------------------------------------------------------- nominal path

#[test]
fn fund_verifies_proof_then_claim_pays_seller_and_publishes_key() {
    let s = setup();
    s.env.cost_estimate().budget().reset_default();
    s.fund();
    let fund_cpu = s.env.cost_estimate().budget().cpu_instruction_cost();
    let fund_mem = s.env.cost_estimate().budget().memory_bytes_cost();
    assert_eq!(s.balances(), (1_000_000_000 - s.amount, s.amount, 0));
    assert_eq!(s.client.get_deal(&s.deal_id).unwrap().state, DealState::Funded);

    // The seller's own transaction, or anyone replaying the visible secret: funds always go to the seller.
    s.env.cost_estimate().budget().reset_default();
    s.client.claim(&s.deal_id, &s.key_secret);
    let claim_cpu = s.env.cost_estimate().budget().cpu_instruction_cost();
    let claim_mem = s.env.cost_estimate().budget().memory_bytes_cost();
    let last = s.env.events().all().events().last().unwrap().clone();
    assert_eq!(s.balances(), (1_000_000_000 - s.amount, 0, s.amount));
    let deal = s.client.get_deal(&s.deal_id).unwrap();
    assert_eq!(deal.state, DealState::Claimed);
    assert_eq!(deal.key_secret, Some(s.key_secret.clone()));
    std::println!("MEASURE fund cpu={fund_cpu} mem={fund_mem} | claim cpu={claim_cpu} mem={claim_mem} | claimed_event={last:?}");
    assert!(fund_cpu < 100_000_000 && claim_cpu < 100_000_000);
}

#[test]
fn key_seen_in_a_failed_transaction_can_be_replayed_by_anyone_but_pays_only_the_seller() {
    let s = setup();
    s.fund();
    // A first claim with a wrong secret fails; the right secret, visible in the mempool, is then replayed by a third party.
    let wrong = fr(&s.env, "42");
    assert_eq!(s.try_claim(&wrong), Err(Error::WrongKey));
    assert_eq!(s.balances().1, s.amount);
    let _ = &s.third_party; // claim takes no caller: there is nobody to redirect the payment to
    s.client.claim(&s.deal_id, &s.key_secret);
    assert_eq!(s.balances(), (1_000_000_000 - s.amount, 0, s.amount));
    assert_eq!(s.token.balance(&s.third_party), 0);
}

// ---------------------------------------------------------------- wrong file / recipient / terms

#[test]
fn wrong_file_ciphertext_or_preview_is_rejected_without_moving_funds() {
    let s = setup();
    let mut retouched = s.offer.clone();
    retouched.orig_commitment = fr(&s.env, RETOUCHED_ORIG_COMMITMENT);
    let mut swapped = s.offer.clone();
    swapped.preview_commitment = s.offer.orig_commitment.clone();
    let mut other_ct = s.offer.clone();
    other_ct.ct_commitment = fr(&s.env, "1");
    let mut other_lock = s.offer.clone();
    other_lock.key_lock = poseidon1(&s.env, &fr(&s.env, "42"));
    for bad in [retouched, swapped, other_ct, other_lock] {
        assert_eq!(s.try_fund_offer(&bad), Err(Error::InvalidProof));
    }
    assert_eq!(s.balances(), (1_000_000_000, 0, 0));
    assert!(s.client.get_deal(&s.deal_id).is_none());
}

#[test]
fn proof_sealed_for_another_agency_or_ephemeral_key_is_rejected() {
    let s = setup();
    let mut other_agency = s.offer.clone();
    // Base8 of Baby Jubjub: a valid point that is not the agency's key.
    other_agency.buyer_pk_x = fr(&s.env, "5299619240641551281634865583518297030282874472190772894086521144482721001553");
    other_agency.buyer_pk_y = fr(&s.env, "16950150798460657717958625567821834550301663161624707787222815936182638968203");
    let mut other_eph = s.offer.clone();
    other_eph.eph_pk_x = s.offer.buyer_pk_x.clone();
    other_eph.eph_pk_y = s.offer.buyer_pk_y.clone();
    assert_eq!(s.try_fund_offer(&other_agency), Err(Error::InvalidProof));
    assert_eq!(s.try_fund_offer(&other_eph), Err(Error::InvalidProof));
}

#[test]
fn proof_cannot_fund_other_terms() {
    let s = setup();
    let (o, p) = (&s.offer, &s.proof);
    assert_eq!(s.try_fund_with(s.deal_id + 1, &s.seller, s.amount, s.deadline, o, p), Err(Error::InvalidProof));
    assert_eq!(s.try_fund_with(s.deal_id, &s.third_party, s.amount, s.deadline, o, p), Err(Error::InvalidProof));
    assert_eq!(s.try_fund_with(s.deal_id, &s.seller, s.amount - 1, s.deadline, o, p), Err(Error::InvalidProof));
    assert_eq!(s.try_fund_with(s.deal_id, &s.seller, s.amount, s.deadline + 1, o, p), Err(Error::InvalidProof));
    assert_eq!(s.balances(), (1_000_000_000, 0, 0));
}

#[test]
fn malformed_proof_or_non_canonical_inputs_are_rejected() {
    let s = setup();
    let mut flipped = s.proof.clone();
    let mut a = flipped.a.to_array();
    a[63] ^= 1;
    flipped.a = BytesN::from_array(&s.env, &a);
    let r = s.try_fund_with(s.deal_id, &s.seller, s.amount, s.deadline, &s.offer, &flipped);
    assert!(matches!(r, Err(Error::InvalidProofPoint) | Err(Error::InvalidProof)), "{r:?}");

    let mut non_canonical = s.offer.clone();
    non_canonical.orig_commitment = BytesN::from_array(&s.env, &[0xff; 32]);
    assert_eq!(s.try_fund_offer(&non_canonical), Err(Error::NonCanonicalInput));
}

// ---------------------------------------------------------------- replay

#[test]
fn replays_are_rejected() {
    let s = setup();
    s.fund();
    assert_eq!(s.try_fund_offer(&s.offer), Err(Error::DealExists));
    assert_eq!(
        s.try_fund_with(s.deal_id + 1, &s.seller, s.amount, s.deadline, &s.offer, &s.proof),
        Err(Error::KeyLockUsed)
    );
    s.client.claim(&s.deal_id, &s.key_secret);
    assert_eq!(s.try_claim(&s.key_secret), Err(Error::NotFunded));
    s.at_ledger(s.deadline + 1);
    assert_eq!(s.try_refund(), Err(Error::NotFunded));
    assert_eq!(s.balances(), (1_000_000_000 - s.amount, 0, s.amount));
}

// ---------------------------------------------------------------- keys

#[test]
fn wrong_or_non_canonical_key_cannot_claim() {
    let s = setup();
    s.fund();
    assert_eq!(s.try_claim(&fr(&s.env, "42")), Err(Error::WrongKey));
    assert_eq!(s.try_claim(&BytesN::from_array(&s.env, &BN254_FR_MODULUS_BE)), Err(Error::NonCanonicalInput));
    assert_eq!(s.try_claim(&BytesN::from_array(&s.env, &[0xff; 32])), Err(Error::NonCanonicalInput));
    assert_eq!(s.balances().1, s.amount);
}

// ---------------------------------------------------------------- expiry

#[test]
fn deadline_rules_claim_until_deadline_refund_after() {
    let s = setup();
    s.fund();
    assert_eq!(s.try_refund(), Err(Error::ClaimWindowOpen));
    s.at_ledger(s.deadline);
    assert_eq!(s.try_refund(), Err(Error::ClaimWindowOpen));
    s.at_ledger(s.deadline + 1);
    assert_eq!(s.try_claim(&s.key_secret), Err(Error::ClaimWindowClosed));
    s.client.refund(&s.deal_id);
    assert_eq!(s.balances(), (1_000_000_000, 0, 0));
    assert_eq!(s.client.get_deal(&s.deal_id).unwrap().state, DealState::Refunded);
}

#[test]
fn late_reveal_is_the_residual_risk_key_visible_and_buyer_refunded() {
    // A claim submitted too late fails on chain, yet its arguments (the key secret) were visible.
    // The agency can then decrypt AND get refunded. This is why the seller first calls `lock_claim` (no secret)
    // and reveals only once the lock is final: see `lock_freezes_refund_so_a_reveal_after_the_claim_deadline_still_pays`.
    let s = setup();
    s.fund();
    s.at_ledger(s.deadline + 1);
    assert_eq!(s.try_claim(&s.key_secret), Err(Error::ClaimWindowClosed));
    s.client.refund(&s.deal_id);
    assert_eq!(s.balances(), (1_000_000_000, 0, 0));
}

#[test]
fn claim_at_the_deadline_ledger_still_pays() {
    let s = setup();
    s.fund();
    s.at_ledger(s.deadline);
    s.client.claim(&s.deal_id, &s.key_secret);
    assert_eq!(s.balances().2, s.amount);
}

// ---------------------------------------------------------------- two-step claim: lock (no secret) then reveal

#[test]
fn lock_freezes_refund_so_a_reveal_after_the_claim_deadline_still_pays() {
    // The fix for the late-reveal risk above: the time-critical step carries no secret.
    let s = setup();
    s.fund();
    s.at_ledger(s.deadline); // last ledger of the claim window
    assert_eq!(s.try_lock(), Ok(()));
    let deal = s.client.get_deal(&s.deal_id).unwrap();
    assert_eq!(deal.state, DealState::ClaimLocked);
    assert_eq!(deal.reveal_deadline, Some(s.deadline + REVEAL_WINDOW));
    assert_eq!(deal.key_secret, None, "locking publishes nothing");
    s.at_ledger(s.deadline + 1);
    assert_eq!(s.try_refund(), Err(Error::ClaimWindowOpen), "refund frozen while the reveal window runs");
    assert_eq!(s.balances().1, s.amount);
    s.client.claim(&s.deal_id, &s.key_secret);
    assert_eq!(s.balances(), (1_000_000_000 - s.amount, 0, s.amount));
    assert_eq!(s.state(), DealState::Claimed);
}

#[test]
fn lock_is_refused_after_the_claim_deadline() {
    let s = setup();
    s.fund();
    s.at_ledger(s.deadline + 1);
    assert_eq!(s.try_lock(), Err(Error::ClaimWindowClosed));
    assert_eq!(s.state(), DealState::Funded);
    s.client.refund(&s.deal_id);
    assert_eq!(s.try_lock(), Err(Error::NotFunded), "a refunded deal cannot be locked");
}

#[test]
fn reveal_window_boundaries() {
    let s = setup();
    s.fund();
    let locked_at = s.env.ledger().sequence();
    s.try_lock().unwrap();
    let reveal_deadline = locked_at + REVEAL_WINDOW;
    s.at_ledger(reveal_deadline);
    assert_eq!(s.try_refund(), Err(Error::ClaimWindowOpen));
    s.at_ledger(reveal_deadline + 1);
    assert_eq!(s.try_claim(&s.key_secret), Err(Error::ClaimWindowClosed));
    s.client.refund(&s.deal_id);
    assert_eq!(s.balances(), (1_000_000_000, 0, 0));
    assert_eq!(s.state(), DealState::Refunded);
}

#[test]
fn claim_on_the_last_ledger_of_the_reveal_window_pays() {
    let s = setup();
    s.fund();
    let locked_at = s.env.ledger().sequence();
    s.try_lock().unwrap();
    s.at_ledger(locked_at + REVEAL_WINDOW);
    s.client.claim(&s.deal_id, &s.key_secret);
    assert_eq!(s.balances().2, s.amount);
}

#[test]
fn lock_requires_the_seller_signature_and_happens_once() {
    let s = setup();
    s.fund();
    s.env.set_auths(&[]);
    let r = s.client.try_lock_claim(&s.deal_id);
    assert!(matches!(r, Err(Err(_))), "host auth failure expected, got {r:?}");
    assert_eq!(s.state(), DealState::Funded);
    s.env.mock_all_auths();
    s.client.lock_claim(&s.deal_id);
    let auths = s.env.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(auths[0].0, s.seller, "only the seller can extend the escrow");
    assert_eq!(s.try_lock(), Err(Error::NotFunded), "a second lock cannot extend the window again");
    s.client.claim(&s.deal_id, &s.key_secret);
    assert_eq!(s.try_lock(), Err(Error::NotFunded));
}

#[test]
fn failed_or_delayed_claim_during_the_reveal_window_can_be_retried_and_pays_only_the_seller() {
    let s = setup();
    s.fund();
    let locked_at = s.env.ledger().sequence();
    s.try_lock().unwrap();
    // First attempt fails (here: wrong key); funds and state unchanged.
    assert_eq!(s.try_claim(&fr(&s.env, "42")), Err(Error::WrongKey));
    assert_eq!(s.state(), DealState::ClaimLocked);
    assert_eq!(s.balances().1, s.amount);
    // Retried much later, after the original claim deadline, by anyone: still pays the seller.
    s.at_ledger(locked_at + REVEAL_WINDOW - 1);
    s.client.claim(&s.deal_id, &s.key_secret);
    assert_eq!(s.balances(), (1_000_000_000 - s.amount, 0, s.amount));
    assert_eq!(s.token.balance(&s.third_party), 0);
    assert_eq!(s.try_claim(&s.key_secret), Err(Error::NotFunded));
    s.at_ledger(locked_at + REVEAL_WINDOW + 1);
    assert_eq!(s.try_refund(), Err(Error::NotFunded));
}

// ---------------------------------------------------------------- payment failure & parameters

#[test]
fn failed_payment_reverts_everything_and_can_be_retried() {
    let s = setup();
    s.token.transfer(&s.buyer, &s.third_party, &(1_000_000_000 - s.amount + 1));
    let r = s.client.try_fund(&s.buyer, &s.deal_id, &s.seller, &s.token.address, &s.amount, &s.deadline, &s.offer, &s.proof);
    assert!(r.is_err(), "insufficient balance must fail");
    assert!(s.client.get_deal(&s.deal_id).is_none());
    assert_eq!(s.token.balance(&s.contract), 0);
    // Nothing was recorded, so the seller never sees a funded escrow and never reveals.
    s.token.transfer(&s.third_party, &s.buyer, &1);
    s.fund();
    assert_eq!(s.client.get_deal(&s.deal_id).unwrap().state, DealState::Funded);
}

#[test]
fn invalid_parameters_are_rejected_before_proof_verification() {
    let s = setup();
    let (o, p) = (&s.offer, &s.proof);
    assert_eq!(s.try_fund_with(s.deal_id, &s.seller, 0, s.deadline, o, p), Err(Error::InvalidAmount));
    assert_eq!(s.try_fund_with(s.deal_id, &s.buyer, s.amount, s.deadline, o, p), Err(Error::SameParty));
    let too_soon = s.env.ledger().sequence() + MIN_CLAIM_WINDOW - 1;
    assert_eq!(s.try_fund_with(s.deal_id, &s.seller, s.amount, too_soon, o, p), Err(Error::DeadlineTooSoon));
    assert_eq!(s.try_claim(&s.key_secret), Err(Error::DealNotFound));
    assert_eq!(s.try_refund(), Err(Error::DealNotFound));
}

#[test]
fn fund_requires_the_agency_signature() {
    let s = setup();
    s.env.set_auths(&[]); // drop the mocked authorizations: nobody signed for the agency
    let r = s.client.try_fund(&s.buyer, &s.deal_id, &s.seller, &s.token.address, &s.amount, &s.deadline, &s.offer, &s.proof);
    assert!(matches!(r, Err(Err(_))), "host auth failure expected, got {r:?}");
    assert!(s.client.get_deal(&s.deal_id).is_none());
    assert_eq!(s.balances(), (1_000_000_000, 0, 0));
}

// ---------------------------------------------------------------- fresh end-to-end vector (scripts/e2e.ts)

/// Run by `pnpm e2e` on a freshly proven offer in out/ (never committed); writes what the chain shows back.
#[test]
#[ignore = "run by scripts/e2e.ts on a fresh proof"]
fn e2e_fresh_offer() {
    let dir = std::env::var("ZKCP_E2E_DIR").expect("ZKCP_E2E_DIR");
    let read = |f: &str| std::fs::read_to_string(std::path::Path::new(&dir).join(f)).unwrap();
    let s = setup_with(SCENARIO, &read("offer.json"), &read("claim-reveal.json"));
    let before = s.balances();
    s.env.cost_estimate().budget().reset_default();
    s.fund();
    let fund_cpu = s.env.cost_estimate().budget().cpu_instruction_cost();
    let fund_mem = s.env.cost_estimate().budget().memory_bytes_cost();
    let funded = s.balances();
    s.env.cost_estimate().budget().reset_default();
    s.client.claim(&s.deal_id, &s.key_secret);
    let claim_cpu = s.env.cost_estimate().budget().cpu_instruction_cost();
    let claim_mem = s.env.cost_estimate().budget().memory_bytes_cost();
    let deal = s.client.get_deal(&s.deal_id).unwrap();
    let mut key = [0u8; 32];
    key.copy_from_slice(&deal.key_secret.unwrap().to_array());
    let key_hex: StdString = key.iter().map(|b| std::format!("{b:02x}")).collect();
    let triple = |b: (i128, i128, i128)| [b.0.to_string(), b.1.to_string(), b.2.to_string()];
    let out = serde_json::json!({
        "state": std::format!("{:?}", deal.state),
        "keySecretFromChainHex": key_hex,
        "balancesBuyerEscrowSeller": { "before": triple(before), "funded": triple(funded), "claimed": triple(s.balances()) },
        "budget": { "fundCpu": fund_cpu, "fundMem": fund_mem, "claimCpu": claim_cpu, "claimMem": claim_mem },
    });
    std::fs::write(std::path::Path::new(&dir).join("chain-result.json"), serde_json::to_string_pretty(&out).unwrap()).unwrap();
}
