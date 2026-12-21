#![no_std]
//! BellRelease · Independent Fixed-VK Groth16 BN254 Verifier for Soroban (Protocol 30).
//!
//! Verifies Groth16 proofs over BN254 for the `resize_2x2_bound` circuit:
//! - Full 128x72 RGB image -> 64x36 exact 2x2 integer average preview (335,943 R1CS constraints)
//! - 2 public Poseidon commitments: `(orig_commitment, preview_commitment)`
//! - Fixed verification key embedded at compile time (immutable, zero admin key, zero storage writes).

mod groth16;
mod vk;

use soroban_sdk::{contract, contractimpl, contracttype, BytesN, Env};

pub use groth16::{
    FixedVerifyingKey, Groth16Proof, VerifierError, BN254_FP_MODULUS_BE, BN254_FR_MODULUS_BE,
};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CircuitInfo {
    pub width: u32,
    pub height: u32,
    pub out_width: u32,
    pub out_height: u32,
    pub public_inputs: u32,
    pub vk_sha256: BytesN<32>,
}

#[contract]
pub struct Groth16ResizeVerifier;

#[contractimpl]
impl Groth16ResizeVerifier {
    /// Verifies a BN254 Groth16 proof against the fixed embedded verification key.
    ///
    /// Returns:
    /// - `Ok(true)` if all inputs are canonical/valid and the Groth16 pairing equation holds.
    /// - `Ok(false)` if inputs are well-formed curve points/scalars but the pairing check fails.
    /// - `Err(VerifierError::NonCanonicalPublicInput)` if either commitment is `>= r`.
    /// - `Err(VerifierError::InvalidProofPoint)` if proof points fail field/flag/infinity/on-curve checks.
    pub fn verify(
        env: Env,
        proof: Groth16Proof,
        orig_commitment: BytesN<32>,
        preview_commitment: BytesN<32>,
    ) -> Result<bool, VerifierError> {
        groth16::verify_with_vk(&env, &vk::FIXED_VK, &proof, &orig_commitment, &preview_commitment)
    }

    /// Returns the SHA-256 digest of the canonical 640-byte embedded verification key.
    pub fn vk_sha256(env: Env) -> BytesN<32> {
        BytesN::from_array(&env, &vk::VK_SHA256)
    }

    /// Returns static circuit metadata bound to this fixed verifier contract.
    pub fn circuit_info(env: Env) -> CircuitInfo {
        CircuitInfo {
            width: 128,
            height: 72,
            out_width: 64,
            out_height: 36,
            public_inputs: 2,
            vk_sha256: BytesN::from_array(&env, &vk::VK_SHA256),
        }
    }
}

#[cfg(test)]
mod tests {
    extern crate std;
    use super::*;
    use soroban_sdk::Env;

    fn hex_to_bytes<const N: usize>(hex: &str) -> [u8; N] {
        assert_eq!(hex.len(), N * 2, "unexpected hex length");
        let mut out = [0u8; N];
        let b = hex.as_bytes();
        for i in 0..N {
            let hi = (b[2 * i] as char).to_digit(16).unwrap() as u8;
            let lo = (b[2 * i + 1] as char).to_digit(16).unwrap() as u8;
            out[i] = (hi << 4) | lo;
        }
        out
    }

    // Real full-image (128x72 -> 64x36, 335,943 constraints) Groth16 BN254 proof for amara-original.png
    fn full_valid_proof(env: &Env) -> Groth16Proof {
        Groth16Proof {
            a: BytesN::from_array(
                env,
                &hex_to_bytes::<64>(
                    "1467fc96720b6a4d02f38f4419657f5cf441b64ff1002c7e1a7fcf7d0cd4b8ac0cd6f90a2cef21572f88f60848b1ef0a0679fcebe07b835f79eb5e7975fb5ff0",
                ),
            ),
            b: BytesN::from_array(
                env,
                &hex_to_bytes::<128>(
                    "1df4101cb9bfdf3b11b914c756754016c335fdaee9ccf0d886d5a13a9e44b20b22ca76db2021ecd196783fb339b3ad3e305191e77f51ac546339b7d80bf30e5f18b2ad26cb38ec7879edbeeb71ddc62aa9adf8266ef4421089cc49a9037d6cd0064e25e14f0a2e10355031b0461a48fb84536cdfd3595364e7883874f842b530",
                ),
            ),
            c: BytesN::from_array(
                env,
                &hex_to_bytes::<64>(
                    "113fe440dbbe8e9016b1aa92cbe64506a351d69f34daf145f79964b04a1a85482bbf3ffcc676de6ed398734161880d127b77dcb0e0757de4b4b9bc465bcd9709",
                ),
            ),
        }
    }

    fn full_pub_orig(env: &Env) -> BytesN<32> {
        BytesN::from_array(
            env,
            &hex_to_bytes::<32>("1ee4169cd15579656a018eb24fbf8a4dc202b1598e0f8de39897dc8e8af1ef17"),
        )
    }

    fn full_pub_prev(env: &Env) -> BytesN<32> {
        BytesN::from_array(
            env,
            &hex_to_bytes::<32>("22f616ce7b63e207b556ba1a2e88934b7e7c9c4b432c325618110a758baa0468"),
        )
    }

    #[test]
    fn valid_full_128x72_groth16_proof_returns_true() {
        let env = Env::default();
        let contract_id = env.register(Groth16ResizeVerifier, ());
        let client = Groth16ResizeVerifierClient::new(&env, &contract_id);

        env.cost_estimate().budget().reset_default();
        let ok = client.verify(
            &full_valid_proof(&env),
            &full_pub_orig(&env),
            &full_pub_prev(&env),
        );
        let cpu = env.cost_estimate().budget().cpu_instruction_cost();
        let mem = env.cost_estimate().budget().memory_bytes_cost();
        std::println!("valid_full_128x72_groth16_proof: ok={ok} cpu={cpu} mem={mem}");
        assert!(ok);
        assert!(cpu < 100_000_000, "CPU budget must fit Soroban 100M limit");
        assert!(mem < 40 * 1024 * 1024, "RAM budget must fit Soroban 40 MiB limit");
    }

    #[test]
    fn retouched_orig_commitment_returns_false() {
        let env = Env::default();
        let contract_id = env.register(Groth16ResizeVerifier, ());
        let client = Groth16ResizeVerifierClient::new(&env, &contract_id);

        let retouched_orig = BytesN::from_array(
            &env,
            &hex_to_bytes::<32>("2d80996a2a566ce6d600b5d9fc02f54a299b5503e466360757aebdc23d7bd20b"),
        );
        assert!(!client.verify(&full_valid_proof(&env), &retouched_orig, &full_pub_prev(&env)));
    }

    #[test]
    fn pixel_13_to_14_and_13_to_12_and_upscaled_return_false() {
        let env = Env::default();
        let contract_id = env.register(Groth16ResizeVerifier, ());
        let client = Groth16ResizeVerifierClient::new(&env, &contract_id);
        let proof = full_valid_proof(&env);
        let prev = full_pub_prev(&env);

        for hex in [
            // pixel (0,0) R 13->14
            "043fb61b53618bd05ffd5a3b2e0e8bc40f39d2492f27e1aa77a8d8f4ffa789eb",
            // pixel (0,0) R 13->12 (identical preview collision)
            "0a11ab4ad3f1f827ab7753099d26e2c4f59ab2664a5776e5f7bb2b837245dc9a",
            // upscaled 64x36 -> 128x72 thumbnail (identical preview)
            "035ca6bf32f093c7611d11df43f4c50680a6e22ae7bc159d171e09f3415ba3b6",
        ] {
            let bad_orig = BytesN::from_array(&env, &hex_to_bytes::<32>(hex));
            assert!(!client.verify(&proof, &bad_orig, &prev));
        }
    }

    #[test]
    fn swapped_commitments_return_false() {
        let env = Env::default();
        let contract_id = env.register(Groth16ResizeVerifier, ());
        let client = Groth16ResizeVerifierClient::new(&env, &contract_id);

        assert!(!client.verify(
            &full_valid_proof(&env),
            &full_pub_prev(&env),
            &full_pub_orig(&env),
        ));
    }

    #[test]
    fn tampered_proof_neg_a_and_neg_c_return_false() {
        let env = Env::default();
        let contract_id = env.register(Groth16ResizeVerifier, ());
        let client = Groth16ResizeVerifierClient::new(&env, &contract_id);

        let mut neg_a = full_valid_proof(&env);
        neg_a.a = BytesN::from_array(
            &env,
            &hex_to_bytes::<64>(
                "1467fc96720b6a4d02f38f4419657f5cf441b64ff1002c7e1a7fcf7d0cd4b8ac238d5568b4427ed288c74fae38cf695391076da587f6472dc2352d9d62819d57",
            ),
        );
        assert!(!client.verify(&neg_a, &full_pub_orig(&env), &full_pub_prev(&env)));

        let mut neg_c = full_valid_proof(&env);
        neg_c.c = BytesN::from_array(
            &env,
            &hex_to_bytes::<64>(
                "113fe440dbbe8e9016b1aa92cbe64506a351d69f34daf145f79964b04a1a854804a50e761abac1bae4b7d2751ff94b4b1c098de087fc4ca88766cfd07caf663e",
            ),
        );
        assert!(!client.verify(&neg_c, &full_pub_orig(&env), &full_pub_prev(&env)));
    }

    #[test]
    fn non_canonical_public_input_at_modulus_rejected() {
        let env = Env::default();
        let contract_id = env.register(Groth16ResizeVerifier, ());
        let client = Groth16ResizeVerifierClient::new(&env, &contract_id);

        let r_bytes = BytesN::from_array(&env, &BN254_FR_MODULUS_BE);
        let res = client.try_verify(&full_valid_proof(&env), &r_bytes, &full_pub_prev(&env));
        assert_eq!(res, Err(Ok(VerifierError::NonCanonicalPublicInput)));
    }

    #[test]
    fn non_canonical_public_input_plus_r_malleability_rejected() {
        let env = Env::default();
        let contract_id = env.register(Groth16ResizeVerifier, ());
        let client = Groth16ResizeVerifierClient::new(&env, &contract_id);

        // Construct orig + r (mod 2^256) which would silently pass if reduced mod r!
        let orig = full_pub_orig(&env).to_array();
        let mut malleated = [0u8; 32];
        let mut carry = 0u16;
        for i in (0..32).rev() {
            let s = orig[i] as u16 + BN254_FR_MODULUS_BE[i] as u16 + carry;
            malleated[i] = (s & 0xff) as u8;
            carry = s >> 8;
        }
        assert_eq!(carry, 0, "orig + r fits in 256 bits");
        let res = client.try_verify(
            &full_valid_proof(&env),
            &BytesN::from_array(&env, &malleated),
            &full_pub_prev(&env),
        );
        assert_eq!(res, Err(Ok(VerifierError::NonCanonicalPublicInput)));
    }

    #[test]
    fn invalid_g1_proof_point_off_curve_rejected() {
        let env = Env::default();
        let contract_id = env.register(Groth16ResizeVerifier, ());
        let client = Groth16ResizeVerifierClient::new(&env, &contract_id);

        let mut proof = full_valid_proof(&env);
        let mut bad_a = [0u8; 64];
        bad_a[31] = 1;
        bad_a[63] = 1; // 1^2 != 1^3 + 3 = 4
        proof.a = BytesN::from_array(&env, &bad_a);

        let res = client.try_verify(&proof, &full_pub_orig(&env), &full_pub_prev(&env));
        assert_eq!(res, Err(Ok(VerifierError::InvalidProofPoint)));
    }

    #[test]
    fn point_at_infinity_in_proof_rejected() {
        let env = Env::default();
        let contract_id = env.register(Groth16ResizeVerifier, ());
        let client = Groth16ResizeVerifierClient::new(&env, &contract_id);

        let mut proof = full_valid_proof(&env);
        proof.a = BytesN::from_array(&env, &[0u8; 64]);

        let res = client.try_verify(&proof, &full_pub_orig(&env), &full_pub_prev(&env));
        assert_eq!(res, Err(Ok(VerifierError::InvalidProofPoint)));
    }

    #[test]
    fn proof_point_with_flag_bits_set_rejected() {
        let env = Env::default();
        let contract_id = env.register(Groth16ResizeVerifier, ());
        let client = Groth16ResizeVerifierClient::new(&env, &contract_id);

        let mut proof = full_valid_proof(&env);
        let mut bad_c = proof.c.to_array();
        bad_c[0] |= 0x80;
        proof.c = BytesN::from_array(&env, &bad_c);

        let res = client.try_verify(&proof, &full_pub_orig(&env), &full_pub_prev(&env));
        assert_eq!(res, Err(Ok(VerifierError::InvalidProofPoint)));
    }

    #[test]
    fn g2_point_at_infinity_rejected() {
        let env = Env::default();
        let contract_id = env.register(Groth16ResizeVerifier, ());
        let client = Groth16ResizeVerifierClient::new(&env, &contract_id);

        let mut proof = full_valid_proof(&env);
        proof.b = BytesN::from_array(&env, &[0u8; 128]);

        let res = client.try_verify(&proof, &full_pub_orig(&env), &full_pub_prev(&env));
        assert_eq!(res, Err(Ok(VerifierError::InvalidProofPoint)));
    }

    #[test]
    fn g2_coordinate_at_fp_modulus_rejected() {
        let env = Env::default();
        let contract_id = env.register(Groth16ResizeVerifier, ());
        let client = Groth16ResizeVerifierClient::new(&env, &contract_id);

        let mut proof = full_valid_proof(&env);
        let mut bad_b = proof.b.to_array();
        bad_b[32..64].copy_from_slice(&BN254_FP_MODULUS_BE);
        proof.b = BytesN::from_array(&env, &bad_b);

        let res = client.try_verify(&proof, &full_pub_orig(&env), &full_pub_prev(&env));
        assert_eq!(res, Err(Ok(VerifierError::InvalidProofPoint)));
    }

    #[test]
    fn g2_off_curve_point_rejected_by_host_pairing() {
        let env = Env::default();
        let contract_id = env.register(Groth16ResizeVerifier, ());
        let client = Groth16ResizeVerifierClient::new(&env, &contract_id);

        let mut proof = full_valid_proof(&env);
        let mut bad_b = [0u8; 128];
        bad_b[31] = 1;
        bad_b[63] = 2;
        bad_b[95] = 3;
        bad_b[127] = 4;
        proof.b = BytesN::from_array(&env, &bad_b);

        let res = client.try_verify(&proof, &full_pub_orig(&env), &full_pub_prev(&env));
        assert!(res.is_err(), "host must reject off-curve G2 point");
    }

    #[test]
    fn vk_sha256_and_circuit_info_match_embedded_key() {
        let env = Env::default();
        let contract_id = env.register(Groth16ResizeVerifier, ());
        let client = Groth16ResizeVerifierClient::new(&env, &contract_id);

        let h = client.vk_sha256();
        assert_eq!(h.to_array(), vk::VK_SHA256);

        let info = client.circuit_info();
        assert_eq!(info.width, 128);
        assert_eq!(info.height, 72);
        assert_eq!(info.out_width, 64);
        assert_eq!(info.out_height, 36);
        assert_eq!(info.public_inputs, 2);
        assert_eq!(info.vk_sha256, h);
    }
}
