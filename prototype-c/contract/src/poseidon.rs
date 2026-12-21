//! circomlib-compatible Poseidon(1) on Soroban's `poseidon_permutation` host function (CAP-75).

use crate::poseidon_params::{MDS, ROUNDS_F, ROUNDS_P, ROUND_CONSTANTS, T};
use soroban_sdk::{symbol_short, Bytes, BytesN, Env, Vec, U256};

fn u256(env: &Env, be: &[u8; 32]) -> U256 {
    U256::from_be_bytes(env, &Bytes::from_array(env, be))
}

/// circomlib `Poseidon(1)([x])`: permutation of `[0, x]`, first state element.
/// `x` must already be canonical (< r); the host would otherwise silently reduce it.
pub fn poseidon1(env: &Env, x: &BytesN<32>) -> BytesN<32> {
    let mut mds: Vec<Vec<U256>> = Vec::new(env);
    for row in MDS.iter() {
        let mut r = Vec::new(env);
        for v in row.iter() {
            r.push_back(u256(env, v));
        }
        mds.push_back(r);
    }
    let mut rc: Vec<Vec<U256>> = Vec::new(env);
    for round in ROUND_CONSTANTS.iter() {
        let mut r = Vec::new(env);
        for v in round.iter() {
            r.push_back(u256(env, v));
        }
        rc.push_back(r);
    }
    let mut input = Vec::new(env);
    input.push_back(U256::from_u32(env, 0));
    input.push_back(U256::from_be_bytes(env, &Bytes::from(x.clone())));
    let out = env.crypto_hazmat().poseidon_permutation(
        &input,
        symbol_short!("BN254"),
        T,
        5,
        ROUNDS_F,
        ROUNDS_P,
        &mds,
        &rc,
    );
    let mut be = [0u8; 32];
    out.get_unchecked(0).to_be_bytes().copy_into_slice(&mut be);
    BytesN::from_array(env, &be)
}
