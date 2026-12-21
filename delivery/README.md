# BellRelease Delivery · Livraison chiffrée et échange atomique paiement / droit de clé (Stellar Testnet)

Package indépendant (`delivery/`) ajoutant à BellRelease la livraison chiffrée d’un original PNG (`fixtures/amara-original.png`) liée au vérificateur Groth16 déjà déployé (`zk/`), avec échange atomique sur chaîne entre paiement et attribution irrévocable du droit de retrait de clé via un **dépositaire de clé indépendant de confiance**.

---

## 1. Pourquoi ne jamais passer la clé (ou une enveloppe ouvrable) dans une transaction Soroban

Sur Stellar / Soroban, toute simulation RPC (`simulateTransaction`) et toute transaction diffusée (`sendTransaction`) exposent leurs arguments en clair dans le mempool et dans l’historique public — **y compris lorsqu’une transaction échoue sur chaîne** (solde insuffisant, erreur d’autorisation, échéance dépassée, erreur de contrat).

Si le vendeur ou le dépositaire incluait la clé de déchiffrement (`CEK`) ou une enveloppe déjà ouvrable par l’acheteur (`Enc(pk_buyer, CEK)`) dans les arguments d’une transaction avant finalité, un acheteur malveillant pourrait faire échouer volontairement le paiement (ex. solde vidé juste avant soumission) et lire la clé dans la transaction échouée sans jamais payer.

**Invariant appliqué ici :** aucune clé brute (`CEK`), aucune enveloppe ouvrable (`keyEnvelope`) et aucun sel d’engagement (`envelopeSalt`) ne transite jamais par une simulation, un mempool, un argument Soroban, un stockage de contrat ou un événement.

---

## 2. Architecture : Contrat atomique + Dépositaire de clé indépendant

```mermaid
sequenceDiagram
  autonumber
  participant S as Vendeur (Amara)
  participant C as Contrat BellReleaseDelivery
  participant ZK as Vérificateur Groth16 (zk/)
  participant K as Dépositaire indépendant
  participant B as Acheteur (Agence)

  S->>S: Chiffre PNG (AES-256-GCM + AAD complet) -> ciphertext_blob
  S->>B: Transmet ciphertext_blob (public, sans clé)
  S->>C: create_deal(orig, preview, zk_proof, png_sha256, ciphertext_sha256, buyer, buyer_kem_pk_sha256)
  C->>ZK: Appel inter-contrat verify(zk_proof, orig_commitment, preview_commitment)
  ZK-->>C: true (sinon rejet #10 InvalidZkProof)
  S->>K: Transmet hors chaîne CEK scellée (ML-KEM-768 vers K)
  K->>K: Vérifie hash chiffré, déchiffre PNG, vérifie AAD, png_sha256, RGB 128x72, deal on-chain
  K->>K: Scelle CEK pour buyer_kem_pk (ML-KEM-768 + HKDF-SHA256 + AES-256-GCM), garde enveloppe hors chaîne
  K->>C: attest_custody(deal_id, png_sha256, ciphertext_sha256, envelope_commitment)
  B->>C: pay_and_grant_key_right(deal_id, buyer, ciphertext_sha256, envelope_commitment)
  Note over C: Atomique : token.transfer(B->S) + PaidAndEntitled + KeyEntitlement irrévocable.<br/>Si paiement échoue -> rollback intégral, zéro droit, zéro clé.
  B->>K: Demande signée Ed25519 (nonce frais, payment_tx_hash)
  K->>C: Vérifie finalité RPC (getTransaction=SUCCESS + get_deal + get_entitlement + paid_ledger)
  K-->>B: Délivre hors chaîne (keyEnvelope, envelopeSalt)
  B->>B: Vérifie SHA-256(envelope_commitment), décapsule ML-KEM-768, déchiffre PNG (AES-256-GCM)
```

### Primitives cryptographiques établies utilisées

- **Chiffrement authentifié du fichier :** AES-256-GCM (NIST SP 800-38D, `node:crypto`) avec AAD structuré liant `network_id || contract_id || deal_id || sha256(buyer) || buyer_kem_pk_sha256 || orig_commitment || preview_commitment || png_sha256`.
- **Enveloppe de clé destinataire & transport dépositaire :** ML-KEM-768 (FIPS 203, `@noble/post-quantum`) + HKDF-SHA256 (RFC 5869, `node:crypto`) + AES-256-GCM.
- **Engagement d’enveloppe sur chaîne :** `SHA-256("bellrelease:envelope-commit:v1" || deal_id || envelope_salt || canonical_envelope_bytes)` — engage le dépositaire avant paiement sans révéler l’enveloppe.
- **Authentification acheteur pour le retrait :** signature Ed25519 du compte Stellar `buyer` (`@stellar/stellar-sdk`) avec nonce anti-rejeu.
- **Vérification ZK sur chaîne :** appel inter-contrat natif Soroban vers le vérificateur Groth16 BN254 déjà déployé (`CBJ4QNT5CXGZVQAK7WIHJHOIFZC73EWGRHLBE7TTVPMX4ZRNWWH2B7WA`).

---

## 3. Modèle de confiance et limites explicites

**Nous ne revendiquons PAS une atomicité cryptographique sans tiers de confiance** (qui exigerait un chiffrement vérifiable sans connaissance — preuve SNARK que le chiffré AES-GCM correspond à l’image engagée en Poseidon — combiné à un mécanisme de libération/adapter signature hors portée de ce prototype).

### Ce qui est prouvé cryptographiquement et appliqué sur chaîne

1. **Preuve d’aperçu Groth16 vérifiée sur chaîne** : `create_deal` invoque directement `CBJ4QNT5...B7WA::verify` ; toute photo retouchée, vignette agrandie ou preuve altérée est rejetée (`#10 InvalidZkProof`).
2. **Atomicité paiement ↔ droit irrévocable** : `pay_and_grant_key_right` exécute `token.transfer(buyer -> seller, amount)` et écrit `PaidAndEntitled` + `KeyEntitlement` dans la même invocation Soroban. En cas d’échec de paiement (ex. solde insuffisant), Soroban annule toute écriture et aucun droit n’est accordé. Une fois `PaidAndEntitled`, aucune fonction (`cancel_deal` incluse) ne peut révoquer ce droit.
3. **Séparation stricte des rôles et liaison complète** : `seller`, `buyer` et `custodian` sont obligatoirement trois adresses distinctes ; chaque transition vérifie `require_auth()`, les hashes liés (`png_sha256`, `ciphertext_sha256`, `envelope_commitment`) et l’absence de rejeu.
4. **Absence totale de clé sur chaîne / en simulation** : auditée automatiquement sur tous les XDR soumis, le chiffré public et `delivery/receipt.json`.
5. **Non-équivocation du dépositaire sur l’enveloppe** : `envelope_commitment` ancré avant paiement empêche le dépositaire de substituer une autre enveloppe après paiement sans être détecté par l’acheteur.

### Ce qui repose sur la confiance envers le dépositaire indépendant

1. **Confidentialité avant finalité** : le dépositaire détient `CEK` et `keyEnvelope` hors chaîne ; il ne doit pas les divulguer avant finalité confirmée sur RPC.
2. **Disponibilité (liveness) après finalité** : après paiement, l’acheteur dépend de la disponibilité du dépositaire (ou d’un quorum seuil en production) pour retirer l’enveloppe. La reprise après redémarrage est testée via `KeyCustodian.fromVaultSnapshot` + nonce frais.
3. **Honnêteté à l’attestation & pont PNG ↔ Poseidon** : le dépositaire vérifie `ciphertext_sha256`, l’authenticité AES-GCM/AAD, `png_sha256`, le décodage PNG 128×72 RGB, la réduction 2×2 64×36 et `sha256(rgb)` face au bundle `zk/soroban_proof_bundle.json`, tandis que le contrat vérifie Groth16 sur `(orig_commitment, preview_commitment)`. Le recalcul Poseidon dans le dépositaire n’est pas embarqué (zéro crypto maison) : un dépositaire malveillant colludant avec le vendeur pourrait attester un fichier incohérent avec `orig_commitment`. En production, un dépositaire exécuterait aussi le calcul Poseidon/witness ou serait remplacé par un réseau seuil (t-of-n) + chiffrement vérifiable.

---

## 4. Preuves réelles sur Stellar Testnet (Protocole 30)

Comptes **Friendbot jetables en mémoire uniquement** (zéro secret persisté ni journalisé). Contrat déployé : [`CBYBSG2FZKHHPLGVOIREHS3BIJONII2SPJGTKXBVSDNFXD5B5JBCHRSM`](https://stellar.expert/explorer/testnet/contract/CBYBSG2FZKHHPLGVOIREHS3BIJONII2SPJGTKXBVSDNFXD5B5JBCHRSM) (TTL étendu à **1 000 000 ledgers**).

| Scénario | Statut | Ledger | Transaction Testnet (Horizon / Stellar Expert) |
|---|---|---:|---|
| Upload Wasm (`12 820 B`) | `SUCCESS` | `6365270` | [`6d238c9e…497d4`](https://stellar.expert/explorer/testnet/tx/6d238c9ee9ed117627ccf2dc98acf33520ce2d475f1d0a8768633add38c497d4) |
| Déploiement contrat | `SUCCESS` | `6365271` | [`dad4bae3…b5087`](https://stellar.expert/explorer/testnet/tx/dad4bae322d70d15d2d29384c5631dae1d5a697973982ee51ca629ac41fb5087) |
| Extension TTL (`1 000 000`) | `SUCCESS` | `6365272` | [`a96e8565…72ff9`](https://stellar.expert/explorer/testnet/tx/a96e8565a54615ad84c37d4f84276e89aae23eef7f95dd30fa68ec677ba72ff9) |
| **Deal 1** · `create_deal` + Groth16 live | `SUCCESS` | `6365273` | [`24562bd0…9ce3e`](https://stellar.expert/explorer/testnet/tx/24562bd051a5ab709b283cbd1970080f613d350d0a0ccef0d293357d25d9ce3e) |
| **Deal 1** · `attest_custody` | `SUCCESS` | `6365274` | [`c89df8a7…cc963`](https://stellar.expert/explorer/testnet/tx/c89df8a79dde5013176dcdd492ee996bce54955d0e2e2357e3548881795cc963) |
| **Deal 1** · Tentative **mauvais acheteur** (`#8`) | **`FAILED`** | `6365275` | [`13015714…1cd0fd`](https://stellar.expert/explorer/testnet/tx/13015714007662574e7c43075d8ffa700461ea42acf106c7a7f20a6c231cd0fd) |
| **Deal 1** · `pay_and_grant_key_right` (`+25 XLM`) | `SUCCESS` | `6365276` | [`24e67aba…56459`](https://stellar.expert/explorer/testnet/tx/24e67aba096a3fa91fcc91487bb04b004f6609010a99f78180ad3bc329a56459) |
| **Deal 2** · `create_deal` (`500 XLM`) | `SUCCESS` | `6365277` | [`a819368d…d8211`](https://stellar.expert/explorer/testnet/tx/a819368dc31a393dc7d3e6ed4a353b51509deb64b2602f6384ed4cefa4ad8211) |
| **Deal 2** · `attest_custody` | `SUCCESS` | `6365278` | [`cea26299…6d712`](https://stellar.expert/explorer/testnet/tx/cea262996e8fb5ce2e0702296d3e4c352e0e86721d531a00da433648dba6d712) |
| **Deal 2** · Réduction solde acheteur (< 500 XLM) | `SUCCESS` | `6365279` | [`b3ad31a4…bfb7d`](https://stellar.expert/explorer/testnet/tx/b3ad31a434f6e9cde87931b7e557b6c3089508973864a5ebaec0b367d0dbfb7d) |
| **Deal 2** · **Paiement échoué** (solde insuffisant → rollback atomique) | **`FAILED`** | `6365280` | [`b9b60fa4…9f618`](https://stellar.expert/explorer/testnet/tx/b9b60fa44324020faf5ffc800554d04b9e36e93852139d074d2d3fce60f9f618) |
| **Deal 3** · `create_deal` (`10 XLM`) | `SUCCESS` | `6365281` | [`01985adc…b73ec`](https://stellar.expert/explorer/testnet/tx/01985adc1af4ea7bfc95e40dabc28db184d17fbf252f3e2eaa56e2c7f61b73ec) |
| **Deal 3** · `attest_custody` | `SUCCESS` | `6365282` | [`1d602a8d…bf97f`](https://stellar.expert/explorer/testnet/tx/1d602a8d3a7576b715f80c26f75e588a526a6badb9b58a76ae6cabbb37dbf97f) |
| **Deal 3** · `cancel_deal` avant paiement | `SUCCESS` | `6365283` | [`3262bb99…10aa4`](https://stellar.expert/explorer/testnet/tx/3262bb992e9db2e189d99ede04db88aad48fc56d8a7704fee1783f1abfa10aa4) |

Artefacts publics complets : [delivery/receipt.json](receipt.json) et chiffré authentifié [delivery/artifacts/amara-original.enc.bin](artifacts/amara-original.enc.bin).

---

## 5. Mesures observées

| Mesure | Valeur |
|---|---:|
| Taille binaire Soroban (`bellrelease_delivery.wasm`) | `12 820 octets` (7 fonctions exportées) |
| Taille PNG original / conteneur chiffré AES-256-GCM | `27 788 B` → `27 826 B` (`+38 B` : magic 6 B + IV 12 B + len 4 B + tag 16 B) |
| Chiffrement local AES-256-GCM + AAD | `1,50 ms` |
| Décapsulation ML-KEM-768 + HKDF-SHA256 + déchiffrement AES-256-GCM | `1,83 ms` |
| Vérification finalité RPC dépositaire (`getTransaction` + `get_deal` + `get_entitlement`) | `556 ms` |
| CPU `create_deal` (avec appel inter-contrat Groth16 BN254) | `28 608 957` instructions (`0,5074381 XLM`) |
| CPU `attest_custody` | `823 127` instructions (`0,0201233 XLM`) |
| CPU `pay_and_grant_key_right` (transfert SAC + droit irrévocable) | `1 056 359` instructions (`0,2165492 XLM`) |
| Total frais réels testnet (14 transactions) | `1,8771391 XLM` (Friendbot jetables) |

---

## 6. Rejouer la vérification sans clé ni secret

Depuis la racine du dépôt (`repo/`), sans compte ni variable d’environnement :

```bash
# 1. Rejeu complet sans clé contre Stellar Testnet + Horizon + roundtrip crypto/dépositaire (10/10)
pnpm exec tsx delivery/scripts/verify-delivery.ts

# 2. Tests unitaires Rust du contrat Soroban (12/12)
cargo test --manifest-path delivery/Cargo.toml

# 3. Tests unitaires TypeScript crypto, dépositaire, reprise sur panne et intégrité receipt.json (9/9)
pnpm exec vitest run delivery/tests/

# 4. Vérification stricte TypeScript du package delivery/
pnpm exec tsc -p delivery/tsconfig.json --noEmit
```

Pour redéployer un jeu frais de transactions sur Stellar Testnet (comptes Friendbot jetables en mémoire) :

```bash
stellar contract build --manifest-path delivery/Cargo.toml
pnpm exec tsx delivery/scripts/deploy-and-run.ts
pnpm exec tsx delivery/scripts/verify-delivery.ts
```
