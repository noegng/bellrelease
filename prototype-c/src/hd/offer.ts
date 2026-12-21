import type { Groth16ProofJson } from 'snarkjs';
import type { PubKey, Zkcp } from '../zkcp.ts';
import { manifestRoot, newHdSecrets, saleBinding, sealHd, tilePublic, tileSignals, tileWitness, type HdSecrets } from './sale.ts';
import { blockMean, tileCount, type HdGeometry } from './tiles.ts';

/** One tile of the public offer: ciphertext + Groth16 proof of `ZkcpTile`. No secret. */
export interface HdTileOffer {
  ciphertext: string[];
  proof: Groth16ProofJson;
  publicSignals: string[];
}

/** Everything the seller sends the agency before funding, plus the preview image it shows. */
export interface HdOffer {
  geometry: HdGeometry;
  keyLock: string;
  buyerPk: string[];
  ephPk: string[];
  /** Informative: the agency recomputes it from the tiles. */
  manifestRoot: string;
  tiles: HdTileOffer[];
}

export type TileProver = (input: Record<string, unknown>, index: number) => Promise<{ proof: Groth16ProofJson; publicSignals: string[] }>;

/**
 * Seller: seals every tile under one release secret, binds all of them to the sale and its manifest,
 * then proves each tile (`concurrency` witnesses at a time, so the 225 witnesses never coexist).
 */
export async function createHdOffer(
  z: Zkcp,
  rgb: Uint8Array,
  geometry: HdGeometry,
  buyerPk: PubKey,
  network: Buffer,
  offerBinding: bigint,
  opts: { prove: TileProver; concurrency: number; secrets?: HdSecrets; onTile?: (index: number, ms: number) => void },
): Promise<{ offer: HdOffer; preview: Uint8Array; keySecret: bigint }> {
  const sealed = sealHd(z, rgb, geometry, buyerPk, opts.secrets ?? newHdSecrets(z));
  const n = tileCount(geometry);
  const publics = Array.from({ length: n }, (_, i) => tilePublic(z, rgb, sealed, i));
  const root = manifestRoot(sealed, publics);
  const binding = saleBinding(network, offerBinding, root);

  const tiles: HdTileOffer[] = new Array(n);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < n; i = next++) {
      const t0 = performance.now();
      const { proof, publicSignals } = await opts.prove(tileWitness(z, rgb, sealed, i, binding, publics[i]), i);
      if (publicSignals.join() !== tileSignals(sealed, publics[i]!, binding).join()) throw new Error(`tile ${i}: prover returned unexpected public signals`);
      tiles[i] = { ciphertext: sealed.ciphertexts[i]!.map(String), proof, publicSignals };
      opts.onTile?.(i, performance.now() - t0);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, opts.concurrency) }, worker));

  return {
    offer: {
      geometry,
      keyLock: sealed.keyLock.toString(),
      buyerPk: buyerPk.map(String),
      ephPk: sealed.ephPk.map(String),
      manifestRoot: root.toString('hex'),
      tiles,
    },
    preview: blockMean(rgb, geometry.width, geometry.height, geometry.logBlock),
    keySecret: sealed.secrets.keySecret,
  };
}
