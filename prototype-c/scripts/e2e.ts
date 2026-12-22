// End-to-end local run with fresh secrets:
//   agency keygen -> seller encrypts + proves -> agency verifies offer -> Soroban fund/claim (Rust testutils)
//   -> agency reads the key secret from the chain result -> decrypts -> compares bytes with the original.
// `--write-fixture` also copies the PUBLIC offer and the claim-revealed secret to fixtures/ (agency key discarded).
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { loadScenario } from '../src/binding.ts';
import { verifyOffer } from '../src/buyer.ts';
import { decodePngRgb } from '../src/png.ts';
import { CIRCUIT_WASM, createOffer, revealDecision } from '../src/seller.ts';
import { witnessInput } from '../src/offer.ts';
import { offerBinding } from '../src/binding.ts';
import { wtns } from 'snarkjs';
import { createZkcp } from '../src/zkcp.ts';
import { EXISTING_PUBLIC_JSON, FIXTURES_DIR, ORIGINAL_PNG, OUT_DIR, PROTO_ROOT, RETOUCHED_PNG } from '../src/paths.ts';
import { encodePng } from '../../scripts/lib/png.ts';

const writeFixture = process.argv.includes('--write-fixture');
const dir = join(OUT_DIR, 'e2e');
mkdirSync(dir, { recursive: true });
const ms = (t0: number) => +(performance.now() - t0).toFixed(1);
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const report: Record<string, unknown> = { date: new Date().toISOString() };

const z = await createZkcp();
const terms = loadScenario();
const [existingOrig, existingPreview] = (JSON.parse(readFileSync(EXISTING_PUBLIC_JSON, 'utf8')) as string[]).map(BigInt) as [bigint, bigint];

// 1. Agency: key pair. Only the public key leaves this process.
const agency = z.newKeyPair();

// 2. Seller (Amara): seal + prove.
const { offer, keySecret, proveMs } = await createOffer(z, ORIGINAL_PNG, agency.pk, terms);
writeFileSync(join(dir, 'offer.json'), JSON.stringify(offer) + '\n');
report.proveMs = +proveMs.toFixed(0);
report.maxRssMiB = Math.round(process.resourceUsage().maxRSS / 1024);
report.offerBytes = statSync(join(dir, 'offer.json')).size;

// 3. Agency: verify before funding.
const vkey = JSON.parse(readFileSync(join(FIXTURES_DIR, 'vkey.json'), 'utf8'));
let t0 = performance.now();
const check = await verifyOffer(z, vkey, offer, { buyerPk: agency.pk, previewCommitment: existingPreview, origCommitment: existingOrig, terms });
report.verifyOfferMs = ms(t0);
if (!check.ok) throw new Error(`offer rejected: ${check.reason}`);

// 4. Seller guard, then the claim publishes the secret (handed to the Rust scenario).
const decision = revealDecision(
  { state: 'Funded', seller: terms.seller, buyer: terms.buyer, token: terms.token, amount: terms.amount, claimDeadlineLedger: terms.claimDeadlineLedger, keyLock: check.keyLock },
  terms,
  check.keyLock,
  terms.fundLedger,
  60,
);
if (!decision.reveal) throw new Error(decision.reason);
writeFileSync(join(dir, 'claim-reveal.json'), JSON.stringify({ keySecret: keySecret.toString() }) + '\n');

// 5. Soroban escrow: fund (on-chain Groth16) + claim, in soroban-sdk testutils.
t0 = performance.now();
execFileSync('cargo', ['test', '--offline', '--quiet', 'e2e_fresh_offer', '--', '--ignored', '--exact', 'test::e2e_fresh_offer'], {
  cwd: join(PROTO_ROOT, 'contract'),
  env: { ...process.env, ZKCP_E2E_DIR: dir },
  stdio: 'inherit',
});
report.sorobanRunMs = ms(t0);
const chain = JSON.parse(readFileSync(join(dir, 'chain-result.json'), 'utf8'));
report.chain = chain;
if (chain.state !== 'Claimed') throw new Error('escrow not claimed');

// 6. Agency: key secret read from the chain result, not from the seller.
const revealed = BigInt('0x' + chain.keySecretFromChainHex);
const original = decodePngRgb(readFileSync(ORIGINAL_PNG));
t0 = performance.now();
const recovered = z.open(offer.ciphertext.map(BigInt), check.ephPk, revealed, agency.sk, original.rgb.length);
report.decryptMs = ms(t0);
const rebuilt = encodePng(original.width, original.height, recovered);
report.recovered = {
  bytes: recovered.length,
  rgbSha256: sha(recovered),
  originalRgbSha256: sha(original.rgb),
  identicalRgb: Buffer.from(recovered).equals(Buffer.from(original.rgb)),
  rebuiltPngSha256: sha(rebuilt),
  originalPngSha256: sha(readFileSync(ORIGINAL_PNG)),
  identicalPngFile: Buffer.from(rebuilt).equals(readFileSync(ORIGINAL_PNG)),
};
writeFileSync(join(dir, 'amara-recovered.png'), rebuilt);

// 7. Negative checks on the same public data.
const other = z.newKeyPair();
const refusals: Record<string, boolean> = {};
const refuses = (name: string, f: () => unknown) => {
  try {
    f();
    refusals[name] = false;
  } catch {
    refusals[name] = true;
  }
};
refuses('otherAgencyWithRevealedKey', () => z.open(offer.ciphertext.map(BigInt), check.ephPk, revealed, other.sk, original.rgb.length));
refuses('agencyWithoutRevealedKey', () => z.open(offer.ciphertext.map(BigInt), check.ephPk, z.randomFieldElement(), agency.sk, original.rgb.length));
// Full-size prover refusal: retouched pixels cannot be proven against the original's commitments.
const retouched = decodePngRgb(readFileSync(RETOUCHED_PNG)).rgb;
const honest = witnessInput(z, original.rgb, original.width, original.height, z.seal(original.rgb, agency.pk), agency.pk, offerBinding(terms));
t0 = performance.now();
try {
  await wtns.calculate({ ...honest, rgb: Array.from(retouched, String) }, CIRCUIT_WASM, { type: 'mem' });
  refusals.retouchedPhotoWitness128x72 = false;
} catch {
  refusals.retouchedPhotoWitness128x72 = true;
}
report.retouchedWitnessMs = ms(t0);
report.refusals = refusals;

if (!(report.recovered as { identicalRgb: boolean }).identicalRgb || Object.values(refusals).includes(false)) {
  throw new Error('end-to-end check failed: ' + JSON.stringify(report, null, 1));
}
writeFileSync(join(dir, 'e2e-report.json'), JSON.stringify(report, null, 1) + '\n');
console.log(JSON.stringify(report, null, 1));

if (writeFixture) {
  copyFileSync(join(dir, 'offer.json'), join(FIXTURES_DIR, 'offer.json'));
  writeFileSync(
    join(FIXTURES_DIR, 'claim-reveal.json'),
    JSON.stringify({ note: 'Secret published by claim (public after payment). Useless without the agency’s private key, destroyed after this run.', keySecret: keySecret.toString() }, null, 1) + '\n',
  );
  console.log('fixtures/offer.json and fixtures/claim-reveal.json updated');
}

process.exit(0);
