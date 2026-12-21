//! Persistent Groth16 prover for one snarkjs proving key (`.zkey`, BN254), used by `src/hd/pool.ts`.
//!
//! Loads the zkey once (public parameters only), then for each request reads a snarkjs `.wtns` witness from
//! stdin (`u32 LE length ‖ bytes`) and writes one JSON line `{"proof":…,"publicSignals":…}` on stdout, in the
//! snarkjs proof format. Same statement and key as `snarkjs groth16 prove`: the quotient is evaluated on the
//! odd coset of the 2n-th roots of unity, which is what the zkey's H section (odd 2n-Lagrange points) encodes.
//! The blinding scalars r, s come from the OS RNG for every proof. Nothing is written to disk.

use ark_bn254::{Bn254, Fq, Fq2, Fr, G1Affine, G1Projective, G2Affine, G2Projective};
use ark_ec::{pairing::Pairing, CurveGroup, VariableBaseMSM};
use ark_ff::{BigInt, Field, PrimeField, UniformRand, Zero};
use ark_poly::{EvaluationDomain, Radix2EvaluationDomain};
use rand::rngs::OsRng;
use rayon::prelude::*;
use std::io::{self, BufWriter, Read, Write};

type Res<T> = Result<T, String>;

struct Reader<'a> {
    b: &'a [u8],
    p: usize,
}

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Res<&'a [u8]> {
        let s = self.b.get(self.p..self.p + n).ok_or("truncated file")?;
        self.p += n;
        Ok(s)
    }
    fn u32(&mut self) -> Res<u32> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into().unwrap()))
    }
    fn u64(&mut self) -> Res<u64> {
        Ok(u64::from_le_bytes(self.take(8)?.try_into().unwrap()))
    }
}

/// iden3 binary container: magic, version, then (id u32, size u64, bytes) sections.
fn sections<'a>(b: &'a [u8], magic: &[u8; 4]) -> Res<Vec<(u32, &'a [u8])>> {
    let mut r = Reader { b, p: 0 };
    if r.take(4)? != magic {
        return Err(format!("not a {} file", std::str::from_utf8(magic).unwrap()));
    }
    let _version = r.u32()?;
    let n = r.u32()?;
    (0..n)
        .map(|_| {
            let id = r.u32()?;
            let size = r.u64()? as usize;
            Ok((id, r.take(size)?))
        })
        .collect()
}

fn section<'a>(s: &[(u32, &'a [u8])], id: u32) -> Res<&'a [u8]> {
    let mut it = s.iter().filter(|(i, _)| *i == id);
    match (it.next(), it.next()) {
        (Some((_, b)), None) => Ok(b),
        _ => Err(format!("section {id} missing or repeated")),
    }
}

fn limbs(b: &[u8]) -> [u64; 4] {
    core::array::from_fn(|i| u64::from_le_bytes(b[8 * i..8 * i + 8].try_into().unwrap()))
}

/// Field element stored in Montgomery form, little-endian (snarkjs "LEM"): same internal form as arkworks.
fn fq_lem(b: &[u8]) -> Fq {
    Fq::new_unchecked(BigInt::new(limbs(b)))
}

fn fr_lem(b: &[u8]) -> Fr {
    Fr::new_unchecked(BigInt::new(limbs(b)))
}

/// Canonical little-endian integer (witness values). Rejects values ≥ r.
fn fr_le(b: &[u8]) -> Res<Fr> {
    Fr::from_bigint(BigInt::new(limbs(b))).ok_or_else(|| "non-canonical witness value".into())
}

fn g1(b: &[u8]) -> Res<G1Affine> {
    let (x, y) = (fq_lem(&b[..32]), fq_lem(&b[32..64]));
    if x.is_zero() && y.is_zero() {
        return Ok(G1Affine::identity());
    }
    let p = G1Affine::new_unchecked(x, y);
    if p.is_on_curve() { Ok(p) } else { Err("G1 point not on curve".into()) }
}

fn g2(b: &[u8]) -> Res<G2Affine> {
    let x = Fq2::new(fq_lem(&b[..32]), fq_lem(&b[32..64]));
    let y = Fq2::new(fq_lem(&b[64..96]), fq_lem(&b[96..128]));
    if x.is_zero() && y.is_zero() {
        return Ok(G2Affine::identity());
    }
    let p = G2Affine::new_unchecked(x, y);
    if p.is_on_curve() { Ok(p) } else { Err("G2 point not on curve".into()) }
}

fn points<T: Send>(b: &[u8], size: usize, count: usize, f: fn(&[u8]) -> Res<T>) -> Res<Vec<T>> {
    if b.len() != size * count {
        return Err(format!("point section: {} bytes, expected {}", b.len(), size * count));
    }
    b.par_chunks(size).map(f).collect()
}

struct Coef {
    matrix: u32,
    constraint: u32,
    signal: u32,
    value: Fr,
}

struct ProvingKey {
    n_vars: usize,
    n_public: usize,
    domain_size: usize,
    alpha1: G1Affine,
    beta1: G1Affine,
    beta2: G2Affine,
    delta1: G1Affine,
    delta2: G2Affine,
    coefs: Vec<Coef>,
    a: Vec<G1Affine>,
    b1: Vec<G1Affine>,
    b2: Vec<G2Affine>,
    c: Vec<G1Affine>,
    h: Vec<G1Affine>,
}

fn load_zkey(bytes: &[u8]) -> Res<ProvingKey> {
    let s = sections(bytes, b"zkey")?;
    if u32::from_le_bytes(section(&s, 1)?[..4].try_into().unwrap()) != 1 {
        return Err("zkey is not groth16".into());
    }
    let mut h = Reader { b: section(&s, 2)?, p: 0 };
    let n8q = h.u32()? as usize;
    let q = h.take(n8q)?;
    let n8r = h.u32()? as usize;
    let r = h.take(n8r)?;
    if n8q != 32 || n8r != 32 || limbs(q) != Fq::MODULUS.0 || limbs(r) != Fr::MODULUS.0 {
        return Err("zkey is not over BN254".into());
    }
    let n_vars = h.u32()? as usize;
    let n_public = h.u32()? as usize;
    let domain_size = h.u32()? as usize;
    let alpha1 = g1(h.take(64)?)?;
    let beta1 = g1(h.take(64)?)?;
    let beta2 = g2(h.take(128)?)?;
    let _gamma2 = g2(h.take(128)?)?;
    let delta1 = g1(h.take(64)?)?;
    let delta2 = g2(h.take(128)?)?;

    let mut c = Reader { b: section(&s, 4)?, p: 0 };
    let n_coefs = c.u32()? as usize;
    let mut coefs = Vec::with_capacity(n_coefs);
    // zkey_new.js stores coefficient·R² (R = 2^256 mod r) so that one Montgomery product with a plain
    // witness value lands in Montgomery form. Read as Montgomery form that is coefficient·R: divide by R.
    let r_inv = Fr::from_bigint(Fr::R).expect("R < r").inverse().expect("R invertible");
    for _ in 0..n_coefs {
        let (matrix, constraint, signal) = (c.u32()?, c.u32()?, c.u32()?);
        let value = fr_lem(c.take(32)?) * r_inv;
        if matrix > 1 || constraint as usize >= domain_size || signal as usize >= n_vars {
            return Err("coefficient out of range".into());
        }
        coefs.push(Coef { matrix, constraint, signal, value });
    }
    Ok(ProvingKey {
        n_vars,
        n_public,
        domain_size,
        alpha1,
        beta1,
        beta2,
        delta1,
        delta2,
        coefs,
        a: points(section(&s, 5)?, 64, n_vars, g1)?,
        b1: points(section(&s, 6)?, 64, n_vars, g1)?,
        b2: points(section(&s, 7)?, 128, n_vars, g2)?,
        c: points(section(&s, 8)?, 64, n_vars - n_public - 1, g1)?,
        h: points(section(&s, 9)?, 64, domain_size, g1)?,
    })
}

fn load_witness(bytes: &[u8], pk: &ProvingKey) -> Res<Vec<Fr>> {
    let s = sections(bytes, b"wtns")?;
    let mut h = Reader { b: section(&s, 1)?, p: 0 };
    let n8 = h.u32()? as usize;
    if n8 != 32 || limbs(h.take(32)?) != Fr::MODULUS.0 {
        return Err("witness is not over BN254 Fr".into());
    }
    let n = h.u32()? as usize;
    if n != pk.n_vars {
        return Err(format!("witness has {n} values, circuit {}", pk.n_vars));
    }
    let w = section(&s, 2)?;
    if w.len() != 32 * n {
        return Err("witness section size".into());
    }
    w.par_chunks(32).map(fr_le).collect()
}

/// Evaluations of A·B − C on the coset ω_{2n}·⟨ω_n⟩, from their evaluations on ⟨ω_n⟩.
fn quotient_evals(pk: &ProvingKey, w: &[Fr]) -> Vec<Fr> {
    let n = pk.domain_size;
    let mut ab = [vec![Fr::zero(); n], vec![Fr::zero(); n]];
    for k in &pk.coefs {
        ab[k.matrix as usize][k.constraint as usize] += k.value * w[k.signal as usize];
    }
    let [mut a, mut b] = ab;
    let mut c: Vec<Fr> = a.par_iter().zip(&b).map(|(x, y)| *x * y).collect();
    let domain = Radix2EvaluationDomain::<Fr>::new(n).expect("power-of-two domain");
    let shift = Radix2EvaluationDomain::<Fr>::new(2 * n).expect("domain 2n").group_gen;
    let to_coset = |v: &mut Vec<Fr>| {
        domain.ifft_in_place(v);
        v.par_chunks_mut(4096).enumerate().for_each(|(chunk, xs)| {
            let mut g = shift.pow([(chunk * 4096) as u64]);
            for x in xs {
                *x *= g;
                g *= shift;
            }
        });
        domain.fft_in_place(v);
    };
    rayon::join(|| to_coset(&mut a), || rayon::join(|| to_coset(&mut b), || to_coset(&mut c)));
    a.par_iter().zip(&b).zip(&c).map(|((x, y), z)| *x * y - z).collect()
}

fn prove(pk: &ProvingKey, w: &[Fr]) -> (G1Affine, G2Affine, G1Affine) {
    let t0 = std::time::Instant::now();
    let p = quotient_evals(pk, w);
    let t1 = t0.elapsed();
    let ((msm_a, msm_b1), (msm_b2, (msm_c, msm_h))) = rayon::join(
        || rayon::join(|| G1Projective::msm_unchecked(&pk.a, w), || G1Projective::msm_unchecked(&pk.b1, w)),
        || {
            rayon::join(
                || G2Projective::msm_unchecked(&pk.b2, w),
                || rayon::join(|| G1Projective::msm_unchecked(&pk.c, &w[pk.n_public + 1..]), || G1Projective::msm_unchecked(&pk.h, &p)),
            )
        },
    );
    if std::env::var_os("TILE_PROVER_TIMING").is_some() {
        eprintln!("tile-prover: quotient {:?}, total {:?}", t1, t0.elapsed());
    }
    let (r, s) = (Fr::rand(&mut OsRng), Fr::rand(&mut OsRng));
    let pi_a = msm_a + pk.alpha1 + pk.delta1 * r;
    let pi_b = msm_b2 + pk.beta2 + pk.delta2 * s;
    let pi_b1 = msm_b1 + pk.beta1 + pk.delta1 * s;
    let pi_c = msm_c + msm_h + pi_a * s + pi_b1 * r - pk.delta1 * (r * s);
    (pi_a.into_affine(), pi_b.into_affine(), pi_c.into_affine())
}

fn proof_json(pk: &ProvingKey, w: &[Fr], (a, b, c): (G1Affine, G2Affine, G1Affine)) -> String {
    let fq = |x: Fq| format!("\"{}\"", x.into_bigint());
    let p1 = |p: G1Affine| format!("[{},{},\"1\"]", fq(p.x), fq(p.y));
    let f2 = |x: Fq2| format!("[{},{}]", fq(x.c0), fq(x.c1));
    let signals: Vec<String> = w[1..=pk.n_public].iter().map(|x| format!("\"{}\"", x.into_bigint())).collect();
    format!(
        "{{\"proof\":{{\"pi_a\":{},\"pi_b\":[{},{},[\"1\",\"0\"]],\"pi_c\":{},\"protocol\":\"groth16\",\"curve\":\"bn128\"}},\"publicSignals\":[{}]}}",
        p1(a),
        f2(b.x),
        f2(b.y),
        p1(c),
        signals.join(",")
    )
}

fn run() -> Res<()> {
    let path = std::env::args().nth(1).ok_or("usage: tile-prover <circuit_final.zkey>")?;
    let pk = load_zkey(&std::fs::read(&path).map_err(|e| format!("{path}: {e}"))?)?;
    // Sanity check of the loaded key: e(α, β) is not the identity.
    if Bn254::pairing(pk.alpha1, pk.beta2).is_zero() {
        return Err("degenerate zkey".into());
    }
    let mut out = BufWriter::new(io::stdout().lock());
    writeln!(out, "{{\"ready\":true,\"nVars\":{},\"nPublic\":{},\"domainSize\":{}}}", pk.n_vars, pk.n_public, pk.domain_size).map_err(|e| e.to_string())?;
    out.flush().map_err(|e| e.to_string())?;
    let mut stdin = io::stdin().lock();
    loop {
        let mut len = [0u8; 4];
        if stdin.read_exact(&mut len).is_err() {
            return Ok(()); // parent closed the pipe
        }
        let mut wtns = vec![0u8; u32::from_le_bytes(len) as usize];
        stdin.read_exact(&mut wtns).map_err(|e| e.to_string())?;
        let line = match load_witness(&wtns, &pk) {
            Ok(w) => proof_json(&pk, &w, prove(&pk, &w)),
            Err(e) => format!("{{\"error\":{:?}}}", e),
        };
        writeln!(out, "{line}").map_err(|e| e.to_string())?;
        out.flush().map_err(|e| e.to_string())?;
    }
}

fn main() {
    if let Err(e) = run() {
        eprintln!("tile-prover: {e}");
        std::process::exit(1);
    }
}
