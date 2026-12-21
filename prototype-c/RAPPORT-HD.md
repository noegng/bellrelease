# Rapport · Extension HD du prototype C (tuiles ZKCP, 1920×1080, photo réelle)

> 21 déc. 2026 · exécution locale uniquement (aucun déploiement, aucune transaction) · Apple Silicon, 10 cœurs, 24 Go.
> Mesures brutes : [results/hd-measures.json](results/hd-measures.json). Code : `circuits/zkcp_tile_lib.circom`, `src/hd/`, `scripts/hd-*.ts`, tests `test/hd-*.check.ts`.

## 1. Verdict

**La limite 128×72 est levée hors chaîne : une vraie photo 1920×1080 (NASA AS11-40-5903, domaine public) a été vendue de bout en bout en local, avec des secrets frais.** Amara a chiffré l’image pour une seule agence en 225 tuiles de 128×72, une preuve Groth16 par tuile. Toutes les preuves sont liées au même secret de libération, à la même agence, à la même vente et à leur position. L’agence a vérifié les 225 preuves et l’aperçu 240×135 en 7,1 s avant de financer. Après la révélation du secret, celui que `claim` publie, elle a récupéré les **6 220 800 octets RGB identiques** à l’original (SHA-256 `658020ad…d904`) en 15,4 s.

Sur la même offre réelle, sept altérations ont été refusées : permutation, omission, duplication, chiffré modifié, aperçu modifié d’un pixel, autre agence et autres termes. Une autre clé d’agence ne déchiffre pas.

**Ce qui manque** : l’intégration au séquestre Soroban. Le contrat déployé n’accepte qu’une preuve 128×72. Il faut une entrée `fund_hd`, décrite au §5 mais ni écrite ni déployée. La vérification des 225 preuves reste locale à l’agence, pas sur la chaîne. Le coût de preuve est élevé : 28,6 min et environ 5,2 Go par processus de preuve.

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
- **Vente.** `saleBinding = SHA-256(domaine ‖ offerBinding(termes) ‖ manifestRoot)`, premier octet mis à zéro. `offerBinding` est la fonction existante (contrat, deal, vendeur, agence, jeton, prix, échéance), que le séquestre recalcule déjà.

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

## 5. Intégration Soroban : ce qui manque

**Non fait dans cette extension : aucun contrat modifié, rien de déployé.** Le séquestre existant (`contract/`, instance testnet `CBEUD6Y4…3KC6`) vérifie une preuve `ZkcpPhoto` à 9 entrées avec une clé de vérification figée. Il ne peut donc pas financer une vente HD telle quelle.

Changement minimal proposé, non implémenté :
- nouvelle entrée `fund_hd(buyer, deal_id, seller, token, amount, claim_deadline, key_lock, manifest_root)` : mêmes contrôles que `fund` (autorisation de l’agence, `DealExists`, `KeyLockUsed`, fenêtre minimale), stockage de `key_lock` et de `manifest_root`, transfert du prix ;
- `lock_claim`, `claim` et `refund` restent **inchangés**, puisqu’ils ne dépendent que de `key_lock`. La protection d’échéance du prototype C (verrou de 720 ledgers, révélation sans simulation) s’applique donc telle quelle.

**Ce que l’on garde.** Paiement conditionnel sans tiers : `claim` paie contre `keySecret` tel que `Poseidon(keySecret) = keyLock`, et ce secret ouvre les 225 tuiles. La sécurité de l’agence ne dépend pas d’une vérification sur la chaîne : elle vérifie localement les 225 preuves **avant** de signer `fund_hd`, et le contrat ne paie que contre la préimage de ce `keyLock`.

**Ce que l’on perd** par rapport au 128×72 : la vérification Groth16 publique sur la chaîne. Un tiers ne peut plus constater depuis le ledger que l’offre était valide. Il peut seulement rejouer la vérification hors chaîne avec l’offre publique (15,6 Mo) et la comparer à `manifest_root` stocké.

**Vérifier les 225 tuiles sur Soroban** (extrapolation, non mesurée) : une preuve à 9 entrées coûte 29,1 M d’instructions dans `fund` (mesuré, `results/measures.json`). Une preuve à 10 entrées coûte à peu près autant. Au plafond de 100 M par transaction (chiffre repris de RAPPORT.md, à vérifier sur la configuration réseau courante), cela fait au plus 3 tuiles par transaction, donc **au moins 75 transactions**. Il faudrait aussi un état intermédiaire et un remboursement si la série n’aboutit pas. C’est faisable, mais lourd. Une agrégation récursive (une preuve pour toutes les tuiles) n’est pas disponible avec la chaîne d’outils installée (circom 2.2.3 et snarkjs 0.7.6, sans Nova ni SnarkPack).

Variante intermédiaire possible : `fund_hd` vérifie sur la chaîne **une** tuile tirée au hasard (≈ 29 M d’instructions) en plus du manifeste. Cela rend publique une partie de la preuve, sans garantie sur les 224 autres.

## 6. Limites

- **Confiance dans la phase 2.** Comme pour la 128×72, la phase 2 de `zkcp_tile_128x72` n’a qu’une contribution, faite en mémoire. Dans une vraie vente, l’agence doit y contribuer.
- **Aperçu.** Le 240×135 par blocs 8×8 est un choix de produit : assez pour reconnaître la photo, très loin de l’original. Un facteur différent demande une recompilation et un nouveau setup.
- **Géométrie.** Les dimensions doivent être des multiples de la tuile (128×72). Une autre taille d’image demande du bourrage, non implémenté, ou une autre tuile.
- **Format.** L’entrée est un PNG RGB 8 bits non entrelacé. La photo source JPEG est convertie par `sips` (macOS). La garantie porte sur les **octets RGB**, pas sur le fichier JPEG d’origine.
- **Confidentialité.** Même limite que le prototype C : ECDH Baby Jubjub et chiffrement Poseidon, pas de protection post-quantique.
- **Disponibilité.** Même hypothèse que le prototype C pour l’inclusion de `claim` dans la fenêtre de révélation.
- **Démo déployée.** Elle n’est ni modifiée ni remplacée : les fichiers sont nouveaux, et `setup-groth16.ts` a seulement reçu deux variables d’environnement facultatives, avec des valeurs par défaut inchangées.

## 7. Reproduire

```bash
cd prototype-c
pnpm install
pnpm typecheck && pnpm test        # dont 21 tests HD : géométrie, circuit (témoins), offre avec vraies preuves 16×8

# Parcours 1920×1080 (photo réelle, secrets frais)
pnpm hd:photo                      # télécharge NASA AS11-40-5903 (domaine public, SHA-256 épinglé) et recadre avec sips
pnpm hd:build                      # ZkcpTile(128, 72, 3) : 383 641 contraintes
PTAU=/chemin/powersOfTau28_hez_final_19.ptau pnpm hd:setup   # écrit fixtures/hd-vkey.json
HD_CONCURRENCY=3 pnpm hd:run       # 225 preuves, vérification agence, refus, déchiffrement → results/hd-measures.json
```

`HD_PHOTO=/chemin/photo.png` remplace la photo par n’importe quel PNG RGB 1920×1080. Les sorties lourdes (`out/hd/offer.json`, aperçu, image déchiffrée) restent dans `out/`, ignoré par git. La photo n’est pas versionnée.
