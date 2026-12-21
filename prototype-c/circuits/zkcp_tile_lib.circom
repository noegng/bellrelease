pragma circom 2.2.3;

// HD extension: one proof per TW×TH tile of a large photo. Every tile proof is bound to the same
// release secret (keyLock), the same designated agency (buyerPk, ephPk), the same sale (saleBinding,
// which commits to the deal terms and to the manifest of all tiles) and to its own position (tileIndex).
// Reuses, unmodified: PoseidonCipherCheck, FieldArrayPoseidonCommitment (zkcp_photo_lib) and
// ByteArrayPoseidonCommitment (existing resize_2x2_bound_lib).
include "./zkcp_photo_lib.circom";

// Exact B×B block mean (floor) of a range-checked RGB tile, B = 2^LOGB, with Poseidon commitments
// to the tile (domain 1001, same packing as the 128×72 photo) and to its preview (domain 1005).
template BlockMeanBound(TW, TH, LOGB) {
    var B = 1 << LOGB;
    assert(TW % B == 0 && TH % B == 0);
    var OUT_W = TW \ B;
    var OUT_H = TH \ B;
    var IN_BYTES = TW * TH * 3;
    var OUT_BYTES = OUT_W * OUT_H * 3;
    var SUM_BITS = 8 + 2 * LOGB;

    signal input rgb[IN_BYTES];
    signal input origCommitment;
    signal input previewCommitment;

    signal inBits[IN_BYTES][8];
    signal sumBits[OUT_BYTES][SUM_BITS];
    signal preview[OUT_BYTES];

    for (var i = 0; i < IN_BYTES; i++) {
        var acc = 0;
        for (var k = 0; k < 8; k++) {
            inBits[i][k] <-- (rgb[i] >> k) & 1;
            inBits[i][k] * (inBits[i][k] - 1) === 0;
            acc += inBits[i][k] * (1 << k);
        }
        rgb[i] === acc;
    }

    for (var oy = 0; oy < OUT_H; oy++) {
        for (var ox = 0; ox < OUT_W; ox++) {
            for (var c = 0; c < 3; c++) {
                var outIdx = (oy * OUT_W + ox) * 3 + c;
                var sum = 0;
                for (var dy = 0; dy < B; dy++) {
                    for (var dx = 0; dx < B; dx++) {
                        sum += rgb[((oy * B + dy) * TW + (ox * B + dx)) * 3 + c];
                    }
                }
                var rem = 0;
                var quot = 0;
                for (var k = 0; k < SUM_BITS; k++) {
                    sumBits[outIdx][k] <-- (sum >> k) & 1;
                    sumBits[outIdx][k] * (sumBits[outIdx][k] - 1) === 0;
                    if (k < 2 * LOGB) {
                        rem += sumBits[outIdx][k] * (1 << k);
                    } else {
                        quot += sumBits[outIdx][k] * (1 << (k - 2 * LOGB));
                    }
                }
                sum === B * B * quot + rem;
                preview[outIdx] <== quot;
            }
        }
    }

    component origHash = ByteArrayPoseidonCommitment(IN_BYTES, 1001);
    for (var i = 0; i < IN_BYTES; i++) { origHash.data[i] <== rgb[i]; }
    origHash.commitment === origCommitment;

    component prevHash = ByteArrayPoseidonCommitment(OUT_BYTES, 1005);
    for (var i = 0; i < OUT_BYTES; i++) { prevHash.data[i] <== preview[i]; }
    prevHash.commitment === previewCommitment;
}

// Same key schedule as ZkcpPhoto, plus the tile index: K_i = Poseidon(ECDH(ephSk, buyerPk), keySecret, i).
// One revealed keySecret opens every tile, and no two tiles share a cipher key (nonce 0 stays safe).
template ZkcpTile(TW, TH, LOGB) {
    var IN_BYTES = TW * TH * 3;
    var N_CHUNKS = (IN_BYTES + 30) \ 31;
    var LEN = N_CHUNKS;
    while (LEN % 3 != 0) { LEN++; }

    signal input rgb[IN_BYTES];
    signal input ciphertext[LEN + 1];
    signal input keySecret;
    signal input ephSk;

    signal input tileIndex;
    signal input origCommitment;
    signal input previewCommitment;
    signal input ctCommitment;
    signal input keyLock;
    signal input buyerPk[2];
    signal input ephPk[2];
    signal input saleBinding;

    component tile = BlockMeanBound(TW, TH, LOGB);
    for (var i = 0; i < IN_BYTES; i++) { tile.rgb[i] <== rgb[i]; }
    tile.origCommitment <== origCommitment;
    tile.previewCommitment <== previewCommitment;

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

    component kdf = Poseidon(4);
    kdf.inputs[0] <== shared.out[0];
    kdf.inputs[1] <== shared.out[1];
    kdf.inputs[2] <== keySecret;
    kdf.inputs[3] <== tileIndex;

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

    component ctHash = FieldArrayPoseidonCommitment(LEN + 1, 1003);
    for (var i = 0; i < LEN + 1; i++) { ctHash.data[i] <== ciphertext[i]; }
    ctHash.commitment === ctCommitment;

    signal bindingSquare <== saleBinding * saleBinding;
}
