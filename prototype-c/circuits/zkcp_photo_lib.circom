pragma circom 2.2.3;

// Existing, unmodified BellRelease circuit: range checks, exact 2x2 average, Poseidon commitments
// (domain 1001 for the original RGB, 1002 for the preview).
include "../../zk/circuits/resize_2x2_bound_lib.circom";
include "circomlib/circuits/poseidon.circom";
include "circomlib/circuits/babyjub.circom";
include "circomlib/circuits/escalarmulany.circom";
include "circomlib/circuits/bitify.circom";

// Poseidon encryption check (Khovratovich / Dusk sponge cipher, rate 3, t = 4).
// Wiring ported from @zk-kit/poseidon-cipher.circom `PoseidonDecryptIterations` (MIT), on top of
// circomlib `PoseidonEx(3, 4)` because zk-kit's `poseidon_old.circom` redeclares circomlib's
// `Poseidon` template. Equivalence with the published JS library is tested (test/circuit.check.ts).
template PoseidonCipherCheck(LEN) {
    assert(LEN % 3 == 0);
    signal input ciphertext[LEN + 1];
    signal input key[2];
    signal output decrypted[LEN];

    var n = LEN \ 3;
    component perm[n + 1];
    perm[0] = PoseidonEx(3, 4);
    perm[0].initialState <== 0;
    perm[0].inputs[0] <== key[0];
    perm[0].inputs[1] <== key[1];
    // nonce = 0 (fresh key per sale), so the domain element is LEN * 2^128.
    perm[0].inputs[2] <== LEN * (1 << 128);

    for (var i = 0; i < n; i++) {
        perm[i + 1] = PoseidonEx(3, 4);
        perm[i + 1].initialState <== perm[i].out[0];
        for (var j = 0; j < 3; j++) {
            decrypted[i * 3 + j] <== ciphertext[i * 3 + j] - perm[i].out[j + 1];
            perm[i + 1].inputs[j] <== ciphertext[i * 3 + j];
        }
    }
    // Authentication element: a wrong key or a modified ciphertext cannot satisfy it.
    ciphertext[LEN] === perm[n].out[1];
}

// Chained Poseidon(16) over field elements, same construction as ByteArrayPoseidonCommitment.
template FieldArrayPoseidonCommitment(N, DOMAIN_TAG) {
    var RATE = 15;
    var N_STEPS = (N + RATE - 1) \ RATE;
    signal input data[N];
    signal output commitment;

    component hashers[N_STEPS];
    for (var s = 0; s < N_STEPS; s++) {
        hashers[s] = Poseidon(16);
        hashers[s].inputs[0] <== s == 0 ? DOMAIN_TAG : hashers[s - 1].out;
        for (var r = 0; r < RATE; r++) {
            var idx = s * RATE + r;
            hashers[s].inputs[r + 1] <== idx < N ? data[idx] : 0;
        }
    }
    commitment <== hashers[N_STEPS - 1].out;
}

// ZKCP statement for one private photo sale to one designated agency:
//   - ciphertext decrypts, under key Poseidon(ECDH(ephSk, buyerPk), keySecret), to the packed RGB bytes
//     whose commitment is origCommitment and whose exact 2x2 average has commitment previewCommitment;
//   - keyLock = Poseidon(keySecret) is the hash lock the Soroban escrow checks before paying;
//   - ephPk = ephSk * Base8 lets only the holder of buyerSk recompute the ECDH secret;
//   - offerBinding (deal terms hash) is bound to the proof so it cannot be reused elsewhere.
template ZkcpPhoto(W, H) {
    var IN_BYTES = W * H * 3;
    var N_CHUNKS = (IN_BYTES + 30) \ 31;
    var LEN = N_CHUNKS;
    while (LEN % 3 != 0) { LEN++; }

    signal input rgb[IN_BYTES];
    signal input ciphertext[LEN + 1];
    signal input keySecret;
    signal input ephSk;

    signal input origCommitment;
    signal input previewCommitment;
    signal input ctCommitment;
    signal input keyLock;
    signal input buyerPk[2];
    signal input ephPk[2];
    signal input offerBinding;

    // 1) Original and preview: the existing proven relation, reused as is.
    component resize = Resize2x2Bound(W, H);
    for (var i = 0; i < IN_BYTES; i++) { resize.rgb[i] <== rgb[i]; }
    resize.origCommitment <== origCommitment;
    resize.previewCommitment <== previewCommitment;

    // 2) Key derivation: designated recipient (ECDH) + released secret.
    component ephPub = BabyPbk();
    ephPub.in <== ephSk;
    ephPub.Ax === ephPk[0];
    ephPub.Ay === ephPk[1];

    component buyerOnCurve = BabyCheck();
    buyerOnCurve.x <== buyerPk[0];
    buyerOnCurve.y <== buyerPk[1];

    component ephBits = Num2Bits(253);
    ephBits.in <== ephSk;
    component shared = EscalarMulAny(253);
    for (var i = 0; i < 253; i++) { shared.e[i] <== ephBits.out[i]; }
    shared.p[0] <== buyerPk[0];
    shared.p[1] <== buyerPk[1];

    component lock = Poseidon(1);
    lock.inputs[0] <== keySecret;
    lock.out === keyLock;

    component kdf = Poseidon(3);
    kdf.inputs[0] <== shared.out[0];
    kdf.inputs[1] <== shared.out[1];
    kdf.inputs[2] <== keySecret;

    // 3) The ciphertext decrypts exactly to the packed original bytes (31 bytes per element) + zero padding.
    component cipher = PoseidonCipherCheck(LEN);
    cipher.key[0] <== kdf.out;
    cipher.key[1] <== 0;
    for (var i = 0; i < LEN + 1; i++) { cipher.ciphertext[i] <== ciphertext[i]; }
    for (var k = 0; k < LEN; k++) {
        var lc = 0;
        var pow = 1;
        for (var b = 0; b < 31; b++) {
            var idx = k * 31 + b;
            if (idx < IN_BYTES) { lc += rgb[idx] * pow; }
            pow = pow * 256;
        }
        cipher.decrypted[k] === lc;
    }

    // 4) The buyer can check the ciphertext it holds against one public field element.
    component ctHash = FieldArrayPoseidonCommitment(LEN + 1, 1003);
    for (var i = 0; i < LEN + 1; i++) { ctHash.data[i] <== ciphertext[i]; }
    ctHash.commitment === ctCommitment;

    // 5) Bind the deal terms (otherwise unconstrained public input).
    signal bindingSquare <== offerBinding * offerBinding;
}
