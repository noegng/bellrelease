# Rapport · Extension HD du prototype C (tuiles ZKCP, 1920×1080, photo réelle)

> **English summary** — A real 1920 × 1080 RGB public-domain photograph (NASA Apollo 11 `AS11-40-5903`) was sold end-to-end on Stellar Testnet (Protocol 30) via an isolated Soroban escrow ([`CCJ55VOI…FIUTQ`](https://stellar.expert/explorer/testnet/contract/CCJ55VOIBLJ5SBNGNFNWVSTD3IYXNUNSLRS4QLTCFW5EP7NVBQWFIUTQ), no admin or upgrade function, Wasm SHA-256 `2b4da77f…4760`). The image is split into 225 tiles of 128 × 72 pixels (`ZkcpTile(128, 72, 3)`, 383,641 constraints per tile), each with a Groth16 proof tying the encrypted tile to its exact 8 × 8 block-averaged preview (assembled into a 240 × 135 preview), the buyer’s Baby Jubjub public key, a shared release lock `Poseidon(keySecret)`, its tile index, and the network- and term-bound `saleBinding` v2. The buyer verifies all 225 proofs locally (~7–11 s) before funding; the seller calls `lock_claim` (pausing refunds for 720 ledgers without sending any secret) and then `claim` (hand-built footprint, no RPC simulation) to collect payment and publish `keySecret` in the same transaction; the buyer decrypts all 6,220,800 RGB bytes identically (SHA-256 `658020ad…d904`) in ~15–24 s. A separate Sale B expired and was refunded with zero secret disclosure. Our native Rust `arkworks` prover cut local Full HD proving time from 28 min 34 s (`1,713.78 s`, ~5.2 GiB/process with 3-process `snarkjs`) to **12 min 41 s** (`761.38 s`, ~1.5 GiB RSS under heavy external load on Aldrin) and **6 min 11 s** (`371.22 s`, ~1.4 GiB RSS under lighter starting load on a second textured 1920 × 1080 scene). Main limits: off-chain Groth16 verification (Soroban verifies funding, offer binding, and the Poseidon hash lock), single-contributor Phase 2 setup, 8 × 8 average preview guarantee only, and classical (non-post-quantum) encryption. Keyless public audit: `cd prototype-c && pnpm hd:verify`. The full French report follows.

> 21 déc. 2026 · Stellar **testnet** uniquement (nouveau contrat isolé, comptes éphémères financés par Friendbot, aucun fonds réel) · Apple Silicon, 10 cœurs, 24 Go.
> Mesures brutes : [results/hd-measures.json](results/hd-measures.json) (référence), [results/hd-measures-native.json](results/hd-measures-native.json), [results/hd-measures-native-second.json](results/hd-measures-native-second.json), [results/hd-prover-benchmarks.json](results/hd-prover-benchmarks.json), [deployments/hd-testnet.json](deployments/hd-testnet.json). Code : `circuits/zkcp_tile_lib.circom`, `src/hd/`, `prover/`, `contract-hd/`, `scripts/hd-*.ts`, tests `test/hd-*.check.ts`.

## 1. Verdict

**Une vraie photo 1920×1080 (NASA AS11-40-5903, domaine public) a été vendue de bout en bout sur Stellar testnet, avec un séquestre Soroban dédié et des secrets frais.** Amara a chiffré l’image pour une seule agence en 225 tuiles de 128×72, une preuve Groth16 par tuile. Chaque preuve est liée au secret de libération, à l’agence, à sa position, et à la vente exacte : réseau, contrat, numéro de vente, prix, jeton, échéance et racine du manifeste. L’agence a vérifié les 225 preuves **localement avant de signer** `fund_hd`. Elle a ensuite comparé la liaison renvoyée par la simulation du contrat à celle des preuves, puis financé. Après `lock_claim` puis `claim` ([`93f3a432…`](https://stellar.expert/explorer/testnet/tx/93f3a43213e9d7e396fdabe5d2e7f7e8e5473a41bb0af214c9f22d722e429ebe)), elle a relu la clé sur le ledger et recomposé les **6 220 800 octets RGB identiques** à l’original (SHA-256 `658020ad…d904`) en 23 s. Une seconde vente, financée puis laissée expirer, a été remboursée sans que la clé soit divulguée.

**La génération est 2,25 fois plus rapide** grâce à un prouveur Groth16 natif (Rust, arkworks) qui lit la même zkey : 761 s au lieu de 1 713,78 s pour les 225 preuves fraîches, avec 1,5 Go de mémoire pour le prouveur au lieu d’environ 5,2 Go par processus. À conditions égales, le gain de débit est de ×4,9 (§4 bis). Toutes les mesures ont été prises alors qu’une autre application chargeait la machine.

**Limite principale** : la chaîne ne vérifie pas les 225 preuves. Elle stocke la racine du manifeste et renvoie la liaison de vente ; la validité de l’offre se vérifie hors chaîne, par l’agence avant de payer et par n’importe qui avec `pnpm hd:verify`, en lisant l’offre publiée (§5).

## 2. Pourquoi des tuiles, et ce que chaque preuve dit

Une preuve unique sur 1920×1080 RGB (6 220 800 octets) coûterait environ 225 fois le circuit 128×72, soit près de 10⁸ contraintes. C’est hors de portée de snarkjs et du fichier pot19 disponible (2¹⁹ = 524 288 contraintes). L’extension découpe donc l’image en **225 tuiles de 128×72**, soit autant de pixels que la photo déjà prouvée, et produit une preuve Groth16 par tuile avec le même circuit `ZkcpTile(128, 72, 3)` de **383 641 contraintes**.

Énoncé prouvé par la tuile `i` (10 entrées publiques : `tileIndex`, `origCommitment`, `previewCommitment`, `ctCommitment`, `keyLock`, `buyerPk[2]`, `ephPk[2]`, `saleBinding`) :

- les 27 648 octets privés sont des octets. Leur engagement Poseidon est `origCommitment` (domaine 1001, même empaquetage que la photo 128×72). Leur **moyenne exacte par blocs 8×8** (plancher) a pour engagement `previewCommitment` (domaine 1005) ;
- le chiffré, dont l’engagement est `ctCommitment`, se déchiffre exactement en ces octets sous `K_i = Poseidon(ECDH(ephSk, buyerPk), keySecret, i)`. Le chiffrement Poseidon est authentifié, le bourrage est nul ;
- `keyLock = Poseidon(keySecret)` et `ephPk = ephSk·B8` ;
- `saleBinding` est une entrée publique contrainte.

L’aperçu de l’image entière (240×135) est exactement l’assemblage des 225 aperçus de tuile, car les blocs 8×8 ne chevauchent jamais deux tuiles (test `hd-tiles`). **La preuve complète aperçu ↔ pixels chiffrés est donc conservée** : chaque pixel de l’aperçu montré à l’agence est la moyenne exacte de 64 pixels que la tuile chiffrée contient.

**Liaison au même secret et à la même vente.**
- **Même secret.** Toutes les tuiles portent le même `keyLock`. Un seul `keySecret`, celui que `claim` publie, ouvre les 225 tuiles. Seule la clé privée de l’agence permet de l’utiliser.
- **Clé distincte par tuile.** L’index entre dans la dérivation de `K_i` : deux tuiles ne partagent jamais de flux de clé (nonce 0 sûr), et une tuile déplacée ne se déchiffre pas à une autre position (refus du circuit, `PoseidonCipherCheck`).
- **Manifeste.** `manifestRoot = SHA-256(domaine ‖ géométrie ‖ nombre de tuiles ‖ keyLock ‖ buyerPk ‖ ephPk ‖ (i, orig_i, preview_i, ct_i) pour chaque tuile, dans l’ordre)`.
- **Vente.** `saleBinding = SHA-256("bellrelease-c:hd-sale:v2" ‖ network id ‖ offerBinding(termes) ‖ manifestRoot)`, premier octet mis à zéro. `network id` = SHA-256 de la phrase réseau (ce que Soroban renvoie par `env.ledger().network_id()`). `offerBinding` est la fonction existante (contrat, deal, vendeur, agence, jeton, prix, échéance). Le contrat HD recalcule cette valeur dans `fund_hd` (§5). La v1 du 21 déc. après-midi n’incluait pas le network id.

## 3. Vérification locale par l’agence avant financement

`verifyHdOffer` (`src/hd/buyer.ts`) refuse l’offre, avec la première raison rencontrée, si :

| Attaque ou erreur | Raison renvoyée | Test |
|---|---|---|
| Géométrie différente de celle convenue | `geometry differs` | `hd-offer` |
| Tuile omise ou ajoutée | `tile count differs` | `hd-offer`, run HD |
| Tuiles permutées ou dupliquées | `tile i: out of place` | `hd-offer`, run HD |
| Tuile valide d’une autre vente (autre secret) | `tile i: other release secret` | `hd-offer` |
| Tuile étrangère dont le verrou est réécrit | aperçu ou liaison qui diffère, sinon preuve invalide | `hd-offer` |
| Chiffré modifié | `tile i: ciphertext does not match its commitment` | `hd-offer`, run HD |
| Aperçu montré ≠ aperçu prouvé (1 pixel) | `tile i: preview differs from the one shown` | `hd-offer`, run HD |
| Scellé pour une autre agence | `sealed for another recipient` | `hd-offer`, run HD |
| Autres termes (prix, deal…) | `tile 0: sale binding differs` | `hd-offer`, run HD |
| Autre réseau (preuves faites pour testnet) | `tile 0: sale binding differs` | `hd-offer`, run HD, run testnet |
| Autre contrat, ou offre d’une autre vente | `tile 0: sale binding differs` | run testnet |
| Preuve altérée | `tile i: invalid Groth16 proof` | `hd-offer` |

Les contrôles sans appariement passent d’abord, puis les 225 vérifications Groth16. Après révélation, `openHdOffer` déchiffre chaque tuile avec contrôle d’authentification. Avec une autre clé d’agence ou un autre secret, le déchiffrement échoue (test `hd-offer` et run HD).

## 4. Mesures sur la photo réelle 1920×1080

Run du 21 déc. 2026, `HD_CONCURRENCY=3 pnpm hd:run`, secrets frais, photo `aldrin-1920x1080.png` (PNG SHA-256 `4ca7da51…12d3`, RGB `658020ad…d904`).

| Étape | Mesuré | Remarque |
|---|---|---|
| Compilation `ZkcpTile(128, 72, 3)` | 31,2 s, 2,9 Go RSS | 383 641 contraintes, 10 entrées publiques |
| Setup Groth16 (pot19 Hermez + 1 contribution) | 263 s, 4,1 Go RSS (4,95 Go d’empreinte max) | zkey hors git |
| Preuves des 225 tuiles, 3 processus | **1 714 s (28,6 min)** murales | par tuile 20,8 / 22,2 / 25,3 s (min / médiane / max) en concurrence |
| Mémoire de preuve | pic 5 370 Mio par processus, parent 329 Mio | 3 × 5,2 Go ≈ 16 Go au total : **estimation**, pics non mesurés simultanément |
| Taille de l’offre publique (JSON) | 16 342 419 octets (15,6 Mo) | 225 chiffrés de 896 éléments + 225 preuves |
| Vérification agence (contrôles + 225 Groth16) | **7,1 s** | avant financement |
| Déchiffrement + recomposition | 15,4 s | 6 220 800 octets, RGB identique |
| Processus principal entier | 1 754 s, pic 5,6 Go (`time -l`, inclut un enfant) | |

Refus observés sur l’offre réelle (`results/hd-measures.json`, `refusals`) :
- tuiles 17 et 18 permutées → `tile 17: out of place` ;
- dernière tuile omise → `tile count differs` ;
- tuile 199 dupliquée en 200 → `tile 200: out of place` ;
- chiffré de la tuile 100 modifié → `tile 100: ciphertext does not match its commitment` ;
- un pixel de l’aperçu (120, 60) modifié → `tile 97: preview differs from the one shown` ;
- autre agence → `sealed for another recipient` ;
- prix + 1 → `tile 0: sale binding differs`.

**Extrapolations, non mesurées** : en séquentiel, une tuile prend environ 10 s (ordre de grandeur repris de la preuve 128×72 du prototype C, 9,8 à 12,1 s, `results/measures.json`), soit environ 38 min pour 225 tuiles. Le parallélisme est borné par la RAM, à environ 5,2 Go par processus. 4K (3840×2160) donnerait 900 tuiles, soit environ 4 fois le temps (≈ 2 h à 3 processus sur cette machine) et une offre d’environ 65 Mo.

## 4 bis. Accélération de la génération (prouveur natif)

Mesures brutes : [results/hd-prover-benchmarks.json](results/hd-prover-benchmarks.json), [results/hd-measures-native.json](results/hd-measures-native.json), `prove` dans [deployments/hd-testnet.json](deployments/hd-testnet.json). Toutes les mesures ont été prises avec une autre application active (un jeu sous Wine, environ 1,4 cœur, charge moyenne 7 à 30). Elles sont donc pessimistes et bruitées.

**Profil d’une preuve snarkjs (une tuile seule, 10 threads).** Témoin 0,67 s, construction des évaluations A·B mono-thread 2,1 s, FFT ≈ 1 s, multi-exponentiations 4,7 s (dont G2 1,35 s et H 1,76 s), soit 9 à 10 s. Chaque processus garde 4,7 à 6,2 Go : les threads ffjavascript conservent leur mémoire wasm. Le parallélisme par processus était donc borné par la RAM, pas par le CPU.

**Pistes essayées, même photo, mêmes garanties** (chaque preuve vérifiée par `snarkjs.groth16.verify` avec `fixtures/hd-vkey.json`) :

| Configuration | s/tuile | RSS des prouveurs | Verdict |
|---|---|---|---|
| Référence 21 déc. : `fullProve` depuis les fichiers, 3 processus | 7,62 (1 713,78 s / 225) | ≈ 16 Go, **estimation** (3 × 5,2 Go) | référence |
| snarkjs persistant : zkey et wasm gardés en mémoire, 1 processus | 9,34 | 6,2 Go | pas de gain : la lecture de la zkey n’était pas le goulet |
| snarkjs persistant, 2 preuves en vol | 12,25 | 6,0 Go | pire (contention des threads) |
| **Natif** : prouveur Groth16 Rust (`prover/`, arkworks) + témoin circom via snarkjs | **2,25 à 2,40** | **1,5 à 1,6 Go** | retenu |
| Natif + 1, 2 ou 3 threads de témoin | 2,78 / 2,81 / 2,91 | 1,5 Go | aucun gain sous charge, retiré |

**À conditions égales**, sur les mêmes 9 tuiles, l’un après l’autre : `legacy` à 3 processus **11,73 s/tuile et 10,1 Go** simultanés ; natif **2,40 s/tuile et 1,56 Go**. Le natif est donc **4,9 fois plus rapide** avec **6,5 fois moins de mémoire**. Hors charge, une preuve Rust prend 1,27 s (FFT 0,2 s, multi-exponentiations 1,06 s). Le témoin circom (≈ 0,7 à 1,1 s) devient le principal coût restant.

**225 preuves fraîches de la photo Aldrin, offre complète** (sceau, engagements et preuves ; la vérification par l’agence est mesurée à part) :

| Run | Durée murale | Mémoire | Remarque |
|---|---|---|---|
| Référence `legacy`, 3 processus (21 déc. 16:17 UTC) | 1 713,78 s (28,6 min) | pics de 5 370 Mio par processus, non simultanés | `results/hd-measures.json` |
| Natif, `pnpm hd:run` (21 déc. 17:18 UTC) | **761,38 s (12,7 min)** | prouveur 1 535 Mio, parent 934 Mio | charge 7,2 → 13,1 ; RGB identique |
| Natif, vente B testnet | 653,2 s (10,9 min) | prouveur 1 491 Mio | idem, financée puis remboursée |
| Natif, vente A testnet | 651,8 s (10,9 min) | prouveur 1 460 Mio | idem, financée puis payée sur testnet |

Les deux ventes testnet ont tourné avec une variante intermédiaire : 1 thread de témoin et 4 preuves en vol. Elle a ensuite été retirée, faute de gain mesurable (ligne « Natif + threads de témoin » ci-dessus). Le run `pnpm hd:run` à 761,38 s correspond au code final : témoin dans le processus principal, 2 preuves en vol.

**Coût.** `pnpm hd:run` natif complet : 829 s réelles, 3 800 s CPU utilisateur et 70 s système (`/usr/bin/time -l`, vérification et déchiffrement inclus), soit environ 1,3 h·cœur pour 225 preuves. Le temps CPU de la référence n’a pas été relevé. Le gain mural sous charge est de **×2,25 à ×2,6** sur les runs complets, et de ×4,9 en débit à conditions égales. L’écart vient du coût restant côté Node (sceau des 225 tuiles et engagements ≈ 27 à 38 s, témoins ≈ 1 s/tuile), que la charge externe aggrave.

**Garanties inchangées.** Même circuit, même zkey (paramètres publics réutilisés, aucun secret réutilisé), même format de preuve, 225 preuves par vente, toutes vérifiées par l’agence avec snarkjs. Le prouveur tire `r` et `s` de l’OS à chaque preuve : deux preuves du même témoin diffèrent (test `hd-native`). Il lit la zkey de snarkjs telle quelle. Les coefficients y sont stockés multipliés par R² : une première version les lisait multipliés par R, et snarkjs a refusé ses preuves. Le test rouge l’a montré avant correction. Le témoin reste calculé par le wasm circom : un témoin incohérent est refusé avant toute preuve.

## 5. Intégration Soroban (testnet)

**Contrat isolé.** `contract-hd/` (crate `bellrelease-zkcp-hd`) est un nouveau contrat ; le séquestre 128×72 et son instance `CBEUD6Y4…3KC6` ne sont pas modifiés. Instance testnet : [`CCJ55VOI…FIUTQ`](https://stellar.expert/explorer/testnet/contract/CCJ55VOIBLJ5SBNGNFNWVSTD3IYXNUNSLRS4QLTCFW5EP7NVBQWFIUTQ), wasm de 15 535 octets (SHA-256 `2b4da77f…4760`, identique à la compilation locale), upload [`a236f88d…`](https://stellar.expert/explorer/testnet/tx/a236f88d3d64710198b666b9895cbd3417ee0e87fe39bea5d60ae860c84c1adc), création [`db0d9514…`](https://stellar.expert/explorer/testnet/tx/db0d9514cc487f798b07129879915569f0abff4aac7fa7da9950b44f31b37794). Six fonctions : `fund_hd`, `lock_claim`, `claim`, `refund`, `get_deal`, `hd_vk_sha256`. Aucune fonction d’administration ni de mise à jour.

**Liaison explicite.** `fund_hd(buyer, deal_id, seller, token, amount, claim_deadline, offer{key_lock, manifest_root, tile_count})` exige l’autorisation de l’agence, un prix positif, deux parties distinctes, au moins une tuile, un `key_lock` canonique, un numéro de vente et un `key_lock` jamais vus sur cette instance, et une échéance suffisante. Il calcule ensuite sur la chaîne :

`saleBinding = SHA-256("bellrelease-c:hd-sale:v2" ‖ network_id ‖ offerBinding(contrat, deal_id, agence, vendeur, jeton, prix, échéance, key_lock) ‖ manifest_root)`, premier octet mis à zéro,

et le renvoie. `network_id` vient de `env.ledger().network_id()` ; la même formule en TypeScript est testée contre un vecteur commun (`SALE_VECTOR` dans `contract-hd/src/test.rs`). Cette valeur est l’entrée publique `saleBinding` de chacune des 225 preuves. Une offre préparée pour un autre réseau, un autre contrat, un autre numéro de vente, un autre prix ou un autre manifeste ne passe donc pas la vérification de l’agence. Un `key_lock` déjà utilisé est refusé par le contrat (`KeyLockUsed`) : le secret d’une vente ne peut pas servir à une autre sur cette instance.

**Ordre des opérations côté agence** (`scripts/hd-testnet-run.ts`, `src/hd/escrow.ts`) :
1. vérifier localement les 225 preuves, le manifeste, l’aperçu et la liaison attendue, calculée avec ses propres termes et le `network_id` testnet ;
2. simuler `fund_hd` et comparer la liaison renvoyée par le contrat à celle des preuves (`fundingDecision`). Si elles diffèrent, l’agence ne signe pas : c’est ce qui s’est produit pour un prix modifié ;
3. signer et soumettre le financement.

`lock_claim`, `claim` et `refund` reprennent le comportement du prototype C : Amara verrouille d’abord une fenêtre de 720 ledgers, confirmée, puis seulement révèle la clé. La transaction `claim` est construite à la main, sans simulation qui exposerait le secret avant soumission.

**Vente HD réelle sur testnet** (`pnpm hd:testnet`, 1 697 s au total, sortie 0) :

| Étape | Transaction | Résultat |
|---|---|---|
| Vente A : financement après vérification des 225 preuves | [`f49f1ea4…`](https://stellar.expert/explorer/testnet/tx/f49f1ea43098f44ff1d05c224799a97e2847a8d88cef5b1ff3c25d17821171db) (ledger 6 370 570) | `fund_hd` : 1 102 285 instructions simulées |
| Vente A : `lock_claim`, confirmé avant toute divulgation | [`75666f52…`](https://stellar.expert/explorer/testnet/tx/75666f52d3e340f395d5fd5eae9b018c0b5275c5d43d6a71d3a3cb455c155851) (6 370 573) | échéance de révélation 6 371 293 |
| Vente A : `claim`, la clé est publiée | [`93f3a432…`](https://stellar.expert/explorer/testnet/tx/93f3a43213e9d7e396fdabe5d2e7f7e8e5473a41bb0af214c9f22d722e429ebe) (6 370 574) | clé lue sur le ledger → RGB identique ; une autre clé d’agence échoue |
| Vente B : financement | [`38385d1f…`](https://stellar.expert/explorer/testnet/tx/38385d1fee63e71457bc07d7906ea964dabbfa62e0d35be2e759cd714f3298ff) (6 370 431) | offre distincte, vérifiée avant de signer |
| Vente B : remboursement par un tiers après l’échéance | [`96ebc435…`](https://stellar.expert/explorer/testnet/tx/96ebc43579cc0fcce87d46aea354ff90441f54997a86705ca5e18b8c4da74086) (6 370 630) | clé jamais divulguée : 0 requête, 0 transaction, 0 événement la contenant |
| Témoin C (1 XLM) : `claim` simulé pour mesurer, puis soumis | [`3add4b3b…`](https://stellar.expert/explorer/testnet/tx/3add4b3b1ff603d08497148c3eab345bec9c891af7d94381d19a5a1e6c5601b3), [`df39b0e5…`](https://stellar.expert/explorer/testnet/tx/df39b0e5939b2cf8e2ff3424ed9b39834c95960ba6775c8ee733ceb67f4c9c52) | 3 033 721 instructions ; empreinte identique à celle construite à la main |

**Refus.** L’agence refuse localement 7 offres :
- l’offre A présentée avec les termes de B, et l’inverse ;
- une offre liée à un autre réseau ;
- une offre liée à un autre contrat ;
- les tuiles 17 et 18 permutées ;
- l’aperçu modifié d’un pixel ;
- une offre préparée pour une autre agence.

Elle refuse aussi, avant de signer, un financement à un autre prix. Sur la chaîne, 11 appels sont refusés en simulation :
- refinancer A (code 3) ;
- réutiliser le `key_lock` de A ou de B dans une nouvelle vente (4, 4) ;
- un remboursement anticipé (13) ;
- un second `lock_claim` (10) ;
- un `lock_claim` sans la signature du vendeur (auth) ;
- une clé fausse (12) ;
- rejouer `claim` (10) ;
- rembourser A après paiement (10) ;
- verrouiller B après l’échéance (11) ;
- rembourser B deux fois (10).

Le détail figure dans `refusals`.

**Comptabilité exacte.** Amara +25,990354 XLM, agence −26,3032001 XLM (prix et frais), séquestre à 0 à la fin. 9 transactions, 21 simulations. Aucune clé secrète dans `deployments/hd-testnet.json` ni dans le journal : le script le contrôle avant d’écrire.

**Vérificateur public.** `pnpm hd:verify` relit l’instance sans compte ni secret et donne 28/28 PASS sur un clone neuf (29/29 si le Wasm a été compilé avec `pnpm contract-hd:build`). Il contrôle :
- le réseau ;
- le hachage du wasm déployé, comparé à la compilation locale si elle existe ;
- la clé de vérification nommée par le contrat ;
- les 9 transactions ;
- les termes de A et de B sur la chaîne ;
- les 225 preuves de l’offre publiée (`deployments/hd-offer-deal-1.json.gz`, 7,3 Mo), avec l’aperçu PNG ;
- la liaison, le manifeste et le `key_lock` stockés, égaux à ceux des preuves ;
- `Poseidon(clé publiée) = key_lock` ;
- la fenêtre de révélation respectée ;
- B remboursée, sans clé, avec un `key_lock` et un manifeste différents de A ;
- le séquestre à 0 ;
- 3 refus encore rejouables après règlement (sur les 11 enregistrés pendant la vente).

**Ce qui est vérifié hors chaîne.** La validité des 225 preuves Groth16 et le lien entre l’offre publiée et `manifest_root`. Le contrat ne fait que stocker cette racine et renvoyer la liaison. Le vérificateur public ne déchiffre pas l’image : il faudrait la clé privée Baby Jubjub de l’agence. L’égalité RGB a été constatée par le script de vente côté agence (`decryption` dans `hd-testnet.json`). Un tiers la tient des preuves : chaque chiffré correspond à la tuile engagée sous ce `key_lock`. Vérifier les 225 tuiles sur Soroban (extrapolation, non mesurée) demanderait au moins 75 transactions, à environ 29 M d’instructions par preuve et au plafond de 100 M (à vérifier sur la configuration réseau courante).

## 6. Limites

- **Confiance dans la phase 2.** Comme pour la 128×72, la phase 2 de `zkcp_tile_128x72` n’a qu’une contribution, faite en mémoire. Dans une vraie vente, l’agence doit y contribuer.
- **Aperçu.** Le 240×135 par blocs 8×8 est un choix de produit : assez pour reconnaître la photo, très loin de l’original. Un facteur différent demande une recompilation et un nouveau setup.
- **Géométrie.** Les dimensions doivent être des multiples de la tuile (128×72). Une autre taille d’image demande du bourrage, non implémenté, ou une autre tuile.
- **Format.** L’entrée est un PNG RGB 8 bits non entrelacé. La photo source JPEG est convertie par `sips` (macOS). La garantie porte sur les **octets RGB**, pas sur le fichier JPEG d’origine.
- **Confidentialité.** Même limite que le prototype C : ECDH Baby Jubjub et chiffrement Poseidon, pas de protection post-quantique.
- **Disponibilité.** Même hypothèse que le prototype C pour l’inclusion de `claim` dans la fenêtre de révélation.
- **Vérification hors chaîne.** Voir §5 : la chaîne n’atteste ni la validité des preuves ni le contenu de l’image. Elle atteste le financement, la liaison, la publication de la clé et le paiement.
- **Unicité du `key_lock`.** Elle est garantie par instance de contrat seulement. Un vendeur qui réutiliserait un secret sur une autre instance le divulguerait ; le script tire un secret frais par vente.
- **Mesures de performance.** Prises sous charge externe (charge moyenne 7 à 30). Le temps CPU de la référence n’a pas été relevé, et les ventes testnet ont utilisé une variante du prouveur retirée ensuite (§4 bis).
- **Démo déployée.** Elle n’est ni modifiée ni remplacée : le contrat HD est une nouvelle instance, et `setup-groth16.ts` a seulement reçu deux variables d’environnement facultatives, avec des valeurs par défaut inchangées. `pnpm testnet:verify` passe toujours : 42/42 sur un clone neuf, 43/43 avec le build Wasm local.

## 7. Reproduire

```bash
cd prototype-c
pnpm install --frozen-lockfile
pnpm typecheck && pnpm test        # 63 tests, dont prouveur natif et liaison de financement
pnpm contract-hd:test              # 15 tests du contrat HD (cargo)

# Vérifier la vente testnet publiée, sans compte ni secret
pnpm hd:verify                     # 28 contrôles (29 avec le Wasm local)

# Rejouer la génération (photo réelle, secrets frais)
pnpm hd:photo                      # NASA AS11-40-5903 (domaine public, SHA-256 épinglé), recadrée avec sips
pnpm hd:build                      # ZkcpTile(128, 72, 3) : 383 641 contraintes
PTAU=/chemin/powersOfTau28_hez_final_19.ptau pnpm hd:setup
pnpm hd:run                        # prouveur natif (défaut) → results/hd-measures-native.json
HD_PROVER=legacy HD_CONCURRENCY=3 pnpm hd:run   # référence snarkjs
pnpm hd:bench                      # débit sur les tuiles de la 1re rangée (HD_BENCH_TILES=1..15)
pnpm hd:profile                    # témoins seuls vs prouveur natif en pipeline

# Nouvelle vente testnet complète (comptes éphémères Friendbot, ≈ 30 min)
pnpm hd:testnet                    # écrit deployments/hd-testnet.json, l’offre publiée et l’aperçu
```

Le prouveur natif est compilé par `cargo build --release --offline` à partir du cache cargo local : rien n’est installé. Variables : `HD_PROVER=native|cached|legacy`, `HD_IN_FLIGHT`, `HD_CONCURRENCY`, `HD_THREADS`. Pour un essai local isolé sur sa propre photo (tout multiple de `128×72`, sans écraser `out/hd/` ni `results/`, sans réseau) : `pnpm hd:try /chemin/photo.png` (options `--check`, `--fit quick|720p|1080p|<W>x<H>`, `--out` ; voir [README.md](README.md)). Les sorties restent dans `out/`, ignoré par git. La photo n’est pas versionnée.

## 8. P2 · Concurrence Rust, essai partiel du 21 décembre

Réduire le pool Rayon de 10 à 8 threads ne donne aucun gain reproductible. Sur les quatre mêmes tuiles en tête de la première rangée, la moyenne par lot passe de 23,86 à 27,14 s. L’ordre 10/8/8/10 inverse le classement entre les deux paires sous charge externe. On garde le réglage existant.

[Mesures brutes et commande](results/hd-p2-threads.json) sur copie isolée, deux preuves en vol et secrets frais à chaque passage. Le chronomètre inclut le scellement et exclut le démarrage du pool et la vérification. Les 16 preuves ont passé la vérification snarkjs. Aucun nouveau parcours complet de 225 tuiles ni extrapolation.

## 9. P1 · Seconde image Full HD (scène texturée à fort contraste)

Mesures brutes : [results/hd-measures-native-second.json](results/hd-measures-native-second.json). Pour vérifier la représentativité sur un contenu visuellement très différent de la photo lunaire d’Aldrin (grands aplats sombres et combinaison blanche), une seconde image `1920×1080` RGB 8 bits est générée de façon déterministe hors git par [`scripts/hd-gen-second-photo.ts`](scripts/hd-gen-second-photo.ts) (graine `0xb311f012` : damier chromatique 64×64 à 8 couleurs saturées/sombres/claires, anneaux concentriques, rayures diagonales, micro-damier 2×2 et grain déterministe par pixel ; moyennes RGB `[130,2, 129,0, 135,8]`, écart-type luminance `65,0` ; PNG SHA-256 `4c761608…28aa`, RGB SHA-256 `8ef9889f…2a2e`).

**Protocole identique.** Même prouveur natif (`mode: native`, `processes: 1`, `inFlight: 2`, 10 threads Rayon par défaut), même circuit `ZkcpTile(128, 72, 3)`, même zkey et même clé de vérification, secrets frais, sans réseau ni transaction Stellar :

```bash
node scripts/hd-gen-second-photo.ts
/usr/bin/time -l pnpm hd:try out/hd-second/contrast-texture-1920x1080.png --out out/hd-second/run
```

| Indicateur | Aldrin (`hd-measures-native.json`) | Scène texturée (`hd-measures-native-second.json`) | Écart |
|---|---|---|---|
| Preuves (225 tuiles, temps mural) | 761,38 s (12 min 41 s) | **371,22 s (6 min 11 s)** | −390,16 s (−51,2 %) |
| Temps mural moyen par preuve | 3,38 s/tuile | **1,65 s/tuile** | −1,73 s/tuile |
| Par tuile (min / médiane / max, 2 en vol) | 3,88 / 6,62 / 7,76 s | **2,24 / 2,89 / 8,39 s** | −1,64 / −3,73 / **+0,63 s** |
| Pic mémoire prouveur natif (`ps`) | 1 535 Mio | **1 407 Mio** | −128 Mio |
| Pic mémoire parent (preuve / global) | 484 / 934 Mio | **432 / 829 Mio** | −52 / −105 Mio |
| Vérification locale (225 Groth16 + manifeste) | OK, 10,8 s | **OK, 7,65 s** (8/8 refus conformes) | −3,15 s |
| Déchiffrement + recomposition RGB | 24,09 s (RGB identique) | **15,47 s** (6 220 800 octets identiques, autre clé refusée) | −8,62 s |
| Taille de l’offre JSON | 16 342 085 octets | 16 342 712 octets | +627 octets |
| Processus entier (`/usr/bin/time -l`) | 829 s réelles (3 800 s user, 70 s sys) | **418,56 s réelles** (2 540,11 s user, 22,73 s sys, max RSS 1 427 Mio) | −410,4 s réelles |

**Conditions et lecture de l’écart.** Même machine (Apple M5, 10 cœurs, 24 Gio RAM), mais charge initiale plus basse : `load average` à **3,38 / 2,60 / 2,58** au départ (contre 7,17 / 7,55 / 9,99 sur Aldrin, pris pendant qu’un jeu sous Wine tournait). Pendant la génération, les relevés `uptime` toutes les 60 s montent de 9,92 à **25,23** (1 min) puis retombent à 20,91 en fin de preuve et 11,61 après sortie du processus. Le gain mural (−51,2 %) ne vient pas d’un contenu « plus facile » — le circuit R1CS est fixe à 383 641 contraintes et le coût Groth16 est quasi indépendant des pixels — mais d’une charge externe moindre au démarrage. Inversement, le pic isolé d’une tuile est légèrement moins bon (8,39 s contre 7,76 s), cohérent avec la montée de charge observée vers la fin du run. Sur une image très texturée sans aplats sombres, l’intégralité du pipeline (225 preuves, vérification acheteur, 8 refus, déchiffrement bit-à-bit exact et empreinte mémoire ≈ 1,4 Gio) reste stable et conforme.
