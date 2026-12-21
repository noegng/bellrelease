pragma circom 2.2.3;

include "circomlib/circuits/poseidon.circom";

// Domain-separated chained Poseidon(16) sponge over raw bytes packed 31 bytes per BN254 Fr.
// Rate = 15 field elements per permutation; inputs[0] carries the running accumulator.
template ByteArrayPoseidonCommitment(N_BYTES, DOMAIN_TAG) {
    var BYTES_PER_FE = 31;
    var N_CHUNKS = (N_BYTES + BYTES_PER_FE - 1) \ BYTES_PER_FE;
    var RATE = 15;
    var N_STEPS = (N_CHUNKS + RATE - 1) \ RATE;

    signal input data[N_BYTES];
    signal output commitment;

    component hashers[N_STEPS];

    for (var s = 0; s < N_STEPS; s++) {
        hashers[s] = Poseidon(16);
        if (s == 0) {
            hashers[s].inputs[0] <== DOMAIN_TAG;
        } else {
            hashers[s].inputs[0] <== hashers[s - 1].out;
        }

        for (var r = 0; r < RATE; r++) {
            var chunkIdx = s * RATE + r;
            if (chunkIdx < N_CHUNKS) {
                var lc = 0;
                var pow = 1;
                for (var b = 0; b < BYTES_PER_FE; b++) {
                    var byteIdx = chunkIdx * BYTES_PER_FE + b;
                    if (byteIdx < N_BYTES) {
                        lc += data[byteIdx] * pow;
                    }
                    pow = pow * 256;
                }
                hashers[s].inputs[r + 1] <== lc;
            } else {
                hashers[s].inputs[r + 1] <== 0;
            }
        }
    }

    commitment <== hashers[N_STEPS - 1].out;
}

// Full ZK resize (2x2 integer average RGB) + Poseidon binding to original RGB and preview RGB.
// Public inputs: ONLY origCommitment and previewCommitment (2 BN254 Fr field elements).
template Resize2x2Bound(W, H) {
    var OUT_W = W \ 2;
    var OUT_H = H \ 2;
    var IN_BYTES = W * H * 3;
    var OUT_BYTES = OUT_W * OUT_H * 3;

    // Row-major RGB bytes of the private full-resolution image.
    signal input rgb[IN_BYTES];
    // Public commitments (checked by verifier / Soroban contract).
    signal input origCommitment;
    signal input previewCommitment;

    signal inBits[IN_BYTES][8];
    signal sumBits[OUT_BYTES][10];
    signal preview[OUT_BYTES];

    // 1) Range-check every private RGB byte to [0, 255].
    for (var i = 0; i < IN_BYTES; i++) {
        var acc = 0;
        for (var k = 0; k < 8; k++) {
            inBits[i][k] <-- (rgb[i] >> k) & 1;
            inBits[i][k] * (inBits[i][k] - 1) === 0;
            acc += inBits[i][k] * (1 << k);
        }
        rgb[i] === acc;
    }

    // 2) Exact 2x2 integer average for every output pixel (ox, oy) and channel c in {0,1,2}.
    for (var oy = 0; oy < OUT_H; oy++) {
        for (var ox = 0; ox < OUT_W; ox++) {
            for (var c = 0; c < 3; c++) {
                var outIdx = (oy * OUT_W + ox) * 3 + c;
                var idx00 = ((2 * oy) * W + (2 * ox)) * 3 + c;
                var idx01 = ((2 * oy) * W + (2 * ox + 1)) * 3 + c;
                var idx10 = ((2 * oy + 1) * W + (2 * ox)) * 3 + c;
                var idx11 = ((2 * oy + 1) * W + (2 * ox + 1)) * 3 + c;

                var sum = rgb[idx00] + rgb[idx01] + rgb[idx10] + rgb[idx11];
                var rem = 0;
                var quot = 0;
                for (var k = 0; k < 10; k++) {
                    sumBits[outIdx][k] <-- (sum >> k) & 1;
                    sumBits[outIdx][k] * (sumBits[outIdx][k] - 1) === 0;
                    if (k < 2) {
                        rem += sumBits[outIdx][k] * (1 << k);
                    } else {
                        quot += sumBits[outIdx][k] * (1 << (k - 2));
                    }
                }
                sum === 4 * quot + rem;
                preview[outIdx] <== quot;
            }
        }
    }

    // 3) Bind private RGB to origCommitment (domain tag = 1001).
    component origHash = ByteArrayPoseidonCommitment(IN_BYTES, 1001);
    for (var i = 0; i < IN_BYTES; i++) {
        origHash.data[i] <== rgb[i];
    }
    origHash.commitment === origCommitment;

    // 4) Bind computed preview to previewCommitment (domain tag = 1002).
    component prevHash = ByteArrayPoseidonCommitment(OUT_BYTES, 1002);
    for (var i = 0; i < OUT_BYTES; i++) {
        prevHash.data[i] <== preview[i];
    }
    prevHash.commitment === previewCommitment;
}
