# Third-Party Notices

Original source files in this repository are released under the [MIT License](LICENSE). Parts of the repository (`prototype-c/` and `zk/`) depend on or interoperate with third-party packages released under copyleft licenses (GNU GPL-3.0), as documented factually below. This document is provided for transparency and is not legal advice.

## 1. Direct GPL-3.0 npm dependencies (`prototype-c/` only)

Verified against `prototype-c/node_modules/*/package.json` and package license files. None of these packages are installed in the root `package.json` or in `web/package.json`.

| Package | Version | License (source) | Usage & repository status |
|---|---|---|---|
| [`circomlib`](https://github.com/iden3/circomlib) | `2.0.5` | `GPL-3.0` (`package.json`) | npm dependency, **not vendored or redistributed in git** (`node_modules/` and `build/` are gitignored). Referenced via Circom `include` directives in `prototype-c/circuits/zkcp_photo_lib.circom` (`poseidon.circom`, `babyjub.circom`, `escalarmulany.circom`, `bitify.circom` — transitively included by `zkcp_tile_lib.circom` and `zkcp_photo.circom`) and `zk/circuits/resize_2x2_bound_lib.circom` (`poseidon.circom`). No `.circom` file from `circomlib` is copied into this repository. |
| [`circomlibjs`](https://github.com/iden3/circomlibjs) | `0.1.7` | `GPL-3.0` (`package.json`) | npm dependency, **not vendored in git**; imported at runtime by `prototype-c/src/` and `prototype-c/scripts/` (Baby Jubjub and Poseidon). **Committed derived data file:** `prototype-c/contract/src/poseidon_params.rs` (also compiled into `prototype-c/contract-hd/src/lib.rs`) contains the numerical BN254 Poseidon(1) round constants (64 × 2) and 2 × 2 MDS matrix exported verbatim from `circomlibjs/src/poseidon_constants.json` by `prototype-c/scripts/export-poseidon.ts`. |
| [`snarkjs`](https://github.com/iden3/snarkjs) | `0.7.6` | `GPL-3.0` (`package.json`, `COPYING`) | npm dependency, **not vendored in git**; imported at runtime by `prototype-c/src/` and `prototype-c/scripts/` for Groth16 setup, proving, and verification. **Committed generated JSON outputs:** `prototype-c/fixtures/hd-vkey.json`, `prototype-c/fixtures/vkey.json`, `prototype-c/fixtures/offer.json`, `prototype-c/deployments/hd-offer-deal-1.json.gz`, `zk/vkey.json`, and `zk/proof.json`. |

Full license text: [GNU General Public License v3.0](https://www.gnu.org/licenses/gpl-3.0.en.html).

## 2. Transitive GPL-3.0 npm dependencies (`prototype-c/` only)

Installed only under `prototype-c/node_modules/.pnpm/` (pulled in by `circomlibjs` and `snarkjs`), **not vendored or redistributed in git**:

| Package | Version(s) | License |
|---|---|---|
| `@iden3/bigarray` | `0.0.2` | `GPL-3.0` |
| `@iden3/binfileutils` | `0.0.12` | `GPL-3.0` |
| `fastfile` | `0.0.20` | `GPL-3.0` |
| `ffjavascript` | `0.2.63`, `0.3.0`, `0.3.1` | `GPL-3.0` |
| `r1csfile` | `0.0.48` | `GPL-3.0` |
| `wasmbuilder` | `0.0.16` | `GPL-3.0` |
| `wasmcurves` | `0.2.2` | `GPL-3.0` |

## 3. External build-time tool (not redistributed)

- **`circom` `2.2.3`** (`GPL-3.0`): external circuit compiler invoked optionally by developers/users to compile `.circom` sources into local `.r1cs` and witness `.wasm` files under gitignored `build/` directories. Not packaged in npm and not committed to this repository.

## 4. Rust / Cargo dependencies

Audited via `cargo metadata` across root `Cargo.toml`, `prototype-c/contract/Cargo.toml`, `prototype-c/contract-hd/Cargo.toml`, and `prototype-c/prover/Cargo.toml`:

- **No pure GPL or LGPL Rust crate is used.**
- One transitive crate, **`r-efi` `7.2.0`**, is tri-licensed under `MIT OR Apache-2.0 OR LGPL-2.1-or-later` (available under the permissive `MIT` or `Apache-2.0` terms).

## 5. Root workspace and web bundle (`web/` and `web/dist/`)

- Neither the root `node_modules/` nor `web/node_modules/` contains any GPL or LGPL dependency (direct or transitive).
- The static web bundle built into `web/dist/` and served on GitHub Pages includes only `@noble/post-quantum` (`^0.5.4`, MIT), `@stellar/stellar-sdk` (`17.5.0`, Apache-2.0), and `poseidon-lite` (`^0.3.0`, MIT). **No GPL or LGPL code is included in `web/dist/`.**

## 6. Other notable permissive third-party dependencies & public assets

- **Stellar SDKs**: `@stellar/stellar-sdk` `17.5.0` and `soroban-sdk` `30.1.0` (Apache-2.0).
- **Cryptography & ZK**: `@zk-kit/poseidon-cipher` `0.3.2` (MIT — `PoseidonCipherCheck` circuit wiring in `prototype-c/circuits/zkcp_photo_lib.circom` was ported from `@zk-kit/poseidon-cipher.circom`, MIT), `poseidon-lite` `0.3.0` (MIT), `@noble/post-quantum` `0.5.4` (MIT), Rust `arkworks` `0.5` crates (`ark-bn254`, `ark-ec`, `ark-ff`, `ark-poly`, `ark-std`), `rand` `0.8`, `rayon` `1` (MIT / Apache-2.0).
- **Public-domain photograph**: NASA Apollo 11 photograph of Buzz Aldrin (`AS11-40-5903`, public domain).
- **Public Phase 1 setup**: Polygon Hermez `powersOfTau28_hez_final_19.ptau` (downloaded externally for local setup; not committed to git).
