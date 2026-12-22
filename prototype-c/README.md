# BellRelease · Full HD developer guide

Run these commands from `prototype-c/` in a complete checkout. The circuit uses shared files in the parent directory. Use Node.js 24 and pnpm.

## Verify the published sale

```sh
pnpm install --frozen-lockfile
pnpm hd:verify
```

The [verifier](scripts/hd-verify-testnet.ts) reads Stellar testnet and checks the public offer. It needs no wallet or proving key. For local checks only, run `node examples/check-offer.ts`. For the escrow lifecycle, see [contract documentation](../CONTRACTS.md).

## Try your own photo

Install Circom 2.2.3 and Rust with Cargo. JPEG conversion and resizing require macOS sips or ffmpeg. Start with a clean build directory. This example downloads the public demo key, checks its digest, and prepares the native prover.

```sh
set -e
pnpm hd:build
key=zkcp_tile_128x72_final.zkey
curl -fL "https://github.com/noegng/bellrelease/releases/download/hd-proving-key-v1/$key" -o "$key"
echo "bacb18c14d39faeb17fa4a133252d394a2b094a1e1f2e02ca7dc0fdbc371db95  $key" | shasum -a 256 -c -
mv -n "$key" build/zkcp_tile_128x72/
cargo fetch --locked --manifest-path prover/Cargo.toml
pnpm hd:try /path/to/photo.jpg --fit quick --check
pnpm hd:try /path/to/photo.jpg --fit quick
```

The quick run uses a 256 × 144 copy. Use `--fit 1920x1080` for the full sale geometry. Without resizing, use an 8-bit RGB PNG with dimensions divisible by 128 × 72. Outputs stay under `out/user-runs/`. Compare the recovered RGB bytes with the prepared image. This offline trial never sends a payment.

## Sell to another person

`pnpm sale` lists the commands for each side of a testnet sale. Secrets stay in `out/sale/buyer` and `out/sale/seller`, both ignored by git. See the [walkthrough](../README.md#sell-a-photo-to-someone).

## Reproduce the setup

See the [public key release](https://github.com/noegng/bellrelease/releases/tag/hd-proving-key-v1) for circuit and verification key checks. For a separate local setup, replace the download step above with the commands below in a fresh checkout after compiling the circuit.

```sh
curl -fLO https://circom.info/powersOfTau28_hez_final_19.ptau
PTAU=./powersOfTau28_hez_final_19.ptau pnpm hd:try:setup
```

This creates a different local key. Keep the published verification key in `fixtures/hd-vkey.json` unchanged. The demo setup has a single local contribution and is intended for testing.

## Development

- `pnpm typecheck` checks the TypeScript sources.
- `pnpm test` exercises local circuits and the native prover. Prepare Circom and the Cargo dependencies first.
- `pnpm contract-hd:test` runs the Rust escrow tests.
- `pnpm contract-hd:build` requires Stellar CLI and the wasm32v1-none Rust target. Run `pnpm hd:verify` again to compare the resulting Wasm with the deployed code.

Read the [measurements](RAPPORT-HD.md) or inspect the [recorded sale](deployments/hd-testnet.json). The [earlier small-image trial](RAPPORT.md) uses a separate contract.
