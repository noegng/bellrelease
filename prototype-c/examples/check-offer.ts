// Offline integration using the published sale as the editor's expected terms.
// In an app, pin these terms and the buyer key independently of the incoming offer.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createZkcp } from '../src/zkcp.ts';
import { decodePngRgb } from '../src/png.ts';
import { HD_1080P } from '../src/hd/tiles.ts';
import { pinnedVkey, verifyHdOffer } from '../src/hd/buyer.ts';
import type { HdOffer } from '../src/hd/offer.ts';

const read = (file: string) => readFileSync(new URL('../' + file, import.meta.url));
const sale = JSON.parse(read('deployments/hd-testnet.json').toString());
const terms = sale.deals.A;
const offer: HdOffer = JSON.parse(gunzipSync(read(terms.offerFile)).toString());
const key = pinnedVkey(read('fixtures/hd-vkey.json'), sale.contract.hdVkSha256);
const [x, y] = terms.agencyBabyJubjubPk;
try {
  const result = await verifyHdOffer(await createZkcp(), key, offer, {
    buyerPk: [BigInt(x), BigInt(y)],
    networkId: Buffer.from(sale.network.networkId, 'hex'),
    offerBinding: BigInt(terms.offerBinding),
    geometry: HD_1080P,
    preview: decodePngRgb(read(terms.previewFile)).rgb,
  });
  if (!result.ok) throw new Error(result.reason);
  console.log('Offer matches the expected preview and sale terms. No payment sent.');
} finally {
  await (globalThis as { curve_bn128?: { terminate(): Promise<void> } }).curve_bn128?.terminate();
}
