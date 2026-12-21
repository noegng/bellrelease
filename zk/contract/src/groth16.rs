use soroban_sdk::{
    contracterror, contracttype,
    crypto::bn254::{Bn254Fr, Bn254G1Affine, Bn254G2Affine},
    vec, BytesN, Env,
};

/// BN254 base field modulus p (big-endian).
/// p = 0x30644e72e131a029b85045b68181585d97816a916871ca8d3c208c16d87cfd47
pub const BN254_FP_MODULUS_BE: [u8; 32] = [
    0x30, 0x64, 0x4e, 0x72, 0xe1, 0x31, 0xa0, 0x29, 0xb8, 0x50, 0x45, 0xb6, 0x81, 0x81, 0x58, 0x5d,
    0x97, 0x81, 0x6a, 0x91, 0x68, 0x71, 0xca, 0x8d, 0x3c, 0x20, 0x8c, 0x16, 0xd8, 0x7c, 0xfd, 0x47,
];

/// BN254 scalar field modulus r (big-endian).
/// r = 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001
pub const BN254_FR_MODULUS_BE: [u8; 32] = [
    0x30, 0x64, 0x4e, 0x72, 0xe1, 0x31, 0xa0, 0x29, 0xb8, 0x50, 0x45, 0xb6, 0x81, 0x81, 0x58, 0x5d,
    0x28, 0x33, 0xe8, 0x48, 0x79, 0xb9, 0x70, 0x91, 0x43, 0xe1, 0xf5, 0x93, 0xf0, 0x00, 0x00, 0x01,
];

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Groth16Proof {
    /// Uncompressed BN254 G1 point A: be(X) || be(Y) (64 bytes).
    pub a: BytesN<64>,
    /// Uncompressed BN254 G2 point B: be(X.c1) || be(X.c0) || be(Y.c1) || be(Y.c0) (128 bytes).
    pub b: BytesN<128>,
    /// Uncompressed BN254 G1 point C: be(X) || be(Y) (64 bytes).
    pub c: BytesN<64>,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum VerifierError {
    /// A public input scalar is >= BN254 Fr modulus r (malleability protection).
    NonCanonicalPublicInput = 1,
    /// A proof point has invalid flags, coordinate >= Fp, is infinity, or is off-curve.
    InvalidProofPoint = 2,
}

#[derive(Copy, Clone)]
pub struct FixedVerifyingKey {
    pub alpha_g1: &'static [u8; 64],
    pub beta_g2: &'static [u8; 128],
    pub gamma_g2: &'static [u8; 128],
    pub delta_g2: &'static [u8; 128],
    pub ic: &'static [[u8; 64]; 3],
}

fn is_canonical_fp(be32: &[u8]) -> bool {
    be32.len() == 32 && be32 < &BN254_FP_MODULUS_BE[..]
}

fn validate_and_parse_fr(bytes: &BytesN<32>) -> Result<Bn254Fr, VerifierError> {
    if bytes.to_array() >= BN254_FR_MODULUS_BE {
        return Err(VerifierError::NonCanonicalPublicInput);
    }
    Ok(Bn254Fr::from_bytes(bytes.clone()))
}

fn validate_and_parse_g1(env: &Env, bytes: &BytesN<64>) -> Result<Bn254G1Affine, VerifierError> {
    let raw = bytes.to_array();
    // EIP-197 / Soroban: top two flag bits must be unset.
    if (raw[0] & 0b1100_0000) != 0 {
        return Err(VerifierError::InvalidProofPoint);
    }
    // Reject point at infinity in proof points.
    if raw.iter().all(|&b| b == 0) {
        return Err(VerifierError::InvalidProofPoint);
    }
    if !is_canonical_fp(&raw[0..32]) || !is_canonical_fp(&raw[32..64]) {
        return Err(VerifierError::InvalidProofPoint);
    }
    let pt = Bn254G1Affine::from_bytes(bytes.clone());
    if !env.crypto().bn254().g1_is_on_curve(&pt) {
        return Err(VerifierError::InvalidProofPoint);
    }
    Ok(pt)
}

fn prevalidate_and_parse_g2(bytes: &BytesN<128>) -> Result<Bn254G2Affine, VerifierError> {
    let raw = bytes.to_array();
    if (raw[0] & 0b1100_0000) != 0 {
        return Err(VerifierError::InvalidProofPoint);
    }
    if raw.iter().all(|&b| b == 0) {
        return Err(VerifierError::InvalidProofPoint);
    }
    for chunk in raw.chunks_exact(32) {
        if !is_canonical_fp(chunk) {
            return Err(VerifierError::InvalidProofPoint);
        }
    }
    // Full G2 on-curve + prime-order subgroup check is enforced by Soroban host in pairing_check().
    Ok(Bn254G2Affine::from_bytes(bytes.clone()))
}

/// Verifies a BN254 Groth16 proof with 2 public inputs against a fixed verification key:
///   e(-A, B) * e(alpha, beta) * e(vk_x, gamma) * e(C, delta) == 1
/// where vk_x = IC[0] + orig_commitment * IC[1] + preview_commitment * IC[2].
pub fn verify_with_vk(
    env: &Env,
    vk: &FixedVerifyingKey,
    proof: &Groth16Proof,
    orig_commitment: &BytesN<32>,
    preview_commitment: &BytesN<32>,
) -> Result<bool, VerifierError> {
    let orig_fr = validate_and_parse_fr(orig_commitment)?;
    let prev_fr = validate_and_parse_fr(preview_commitment)?;

    let a = validate_and_parse_g1(env, &proof.a)?;
    let b = prevalidate_and_parse_g2(&proof.b)?;
    let c = validate_and_parse_g1(env, &proof.c)?;

    let bn254 = env.crypto().bn254();

    let ic0 = Bn254G1Affine::from_array(env, &vk.ic[0]);
    let ic1 = Bn254G1Affine::from_array(env, &vk.ic[1]);
    let ic2 = Bn254G1Affine::from_array(env, &vk.ic[2]);

    let msm = bn254.g1_msm(vec![env, ic1, ic2], vec![env, orig_fr, prev_fr]);
    let vk_x = bn254.g1_add(&ic0, &msm);

    let alpha = Bn254G1Affine::from_array(env, vk.alpha_g1);
    let beta = Bn254G2Affine::from_array(env, vk.beta_g2);
    let gamma = Bn254G2Affine::from_array(env, vk.gamma_g2);
    let delta = Bn254G2Affine::from_array(env, vk.delta_g2);

    let neg_a = -a;
    let vp1 = vec![env, neg_a, alpha, vk_x, c];
    let vp2 = vec![env, b, beta, gamma, delta];

    Ok(bn254.pairing_check(vp1, vp2))
}
