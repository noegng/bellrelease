import {test,expect} from "vitest";
import {readFileSync} from "node:fs";
test("distinct recorded rejection receipts",()=>{
 const p=JSON.parse(readFileSync("deployments/testnet-proof.json","utf8"));
 const hashes=Object.values(p.failedTransactions);
 expect(new Set(hashes).size).toBe(p.reject101Error ? 3 : 1);
 for(const hash of hashes) expect(hash).toMatch(/^[a-f0-9]{64}$/);
});
