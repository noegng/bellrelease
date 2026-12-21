pragma circom 2.2.3;

include "./resize_2x2_bound_lib.circom";

// Full 128x72 -> 64x36 RGB 2x2 integer average WITH Poseidon binding to original & preview.
component main {public [origCommitment, previewCommitment]} = Resize2x2Bound(128, 72);
