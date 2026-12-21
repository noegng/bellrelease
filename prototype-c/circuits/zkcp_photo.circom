pragma circom 2.2.3;

include "./zkcp_photo_lib.circom";

// Full 128x72 RGB photo sold privately to one agency (9 public inputs).
component main {public [origCommitment, previewCommitment, ctCommitment, keyLock, buyerPk, ephPk, offerBinding]} = ZkcpPhoto(128, 72);
