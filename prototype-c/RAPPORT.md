# Rapport · Prototype C de BellRelease sans dépositaire (ZKCP Groth16 + Soroban préfinancé)

> 21 déc. 2026 · exécution locale uniquement (soroban-sdk 30.1.0 testutils), aucune transaction publique, aucun fonds réel · machine Apple Silicon, 10 cœurs, 24 Go.
> Mesures brutes : [results/measures.json](results/measures.json). Reproduction : [README.md](README.md).

## 1. Verdict

**Le prototype fonctionne de bout en bout sur l’image entière 128×72, avec des secrets frais à chaque run.** Une seule preuve Groth16 (455 200 contraintes) relie le chiffré publié, l’original RGB canonique et l’aperçu 2×2 Poseidon déjà prouvé dans `zk/`. Les engagements sont identiques à `zk/public.json`. Le séquestre Soroban vérifie cette preuve au financement (29,1 M d’instructions, 29 % du plafond de 100 M), puis paie Amara contre la révélation du secret de libération (1,5 M d’instructions). L’agence récupère les **27 648 octets RGB identiques** à l’original et **reconstruit le fichier PNG à l’octet près** (SHA-256 `4a58147732d0…a15c`, valeur égale à celle de `fixtures/amara-original.png`). Le dépositaire n’est plus nécessaire.

**Ce qui manque pour une garantie réelle** (§4) : une cérémonie de phase 2 à laquelle l’agence contribue, une confidentialité post-quantique, l’essai sur testnet et la mesure des frais.

## 2. Ce qui est prouvé, et par quel test

| Exigence | Résultat observé | Preuve |
|---|---|---|
| Lien chiffré ↔ original ↔ aperçu 2×2 | Une preuve unique. `origCommitment` et `previewCommitment` sont égaux à `zk/public.json` | `test/commitments.check.ts`, `test/offer.check.ts` (preuve réelle 128×72), Rust `fund_verifies_proof_then_claim_pays_seller_and_publishes_key` |
| Image entière 128×72, octets récupérés | RGB identique sur 27 648 octets ; PNG reconstruit identique au fichier | `pnpm e2e` → `identicalRgb: true`, `identicalPngFile: true` (2 runs) |
| Déchiffrement réservé à l’agence | Avec le secret révélé, une autre clé Baby Jubjub échoue (élément d’authentification) | `cipher.check.ts`, e2e `otherAgencyWithRevealedKey: true` |
| Mauvais fichier | Photo retouchée : témoin refusé en 128×72 (`Resize2x2Bound`) et `InvalidProof` on-chain. Chiffré d’un autre fichier : refusé dans le circuit et par l’agence | e2e `retouchedPhotoWitness128x72: true`, `circuit.check.ts`, Rust `wrong_file_ciphertext_or_preview_is_rejected_without_moving_funds`, `offer.check.ts` |
| Mauvaise clé | Secret aléatoire : déchiffrement refusé, `claim` → `WrongKey`, scalaire ≥ r → `NonCanonicalInput` | `cipher.check.ts`, Rust `wrong_or_non_canonical_key_cannot_claim` |
| Mauvais destinataire | Preuve scellée pour une autre clé publique ou une autre clé éphémère : `InvalidProof` ; l’agence refuse avant de payer | Rust `proof_sealed_for_another_agency_or_ephemeral_key_is_rejected`, `offer.check.ts`, `circuit.check.ts` |
| Autres termes | Autre deal, vendeur, prix ou échéance : `InvalidProof` (liaison recalculée par le contrat) | Rust `proof_cannot_fund_other_terms`, vecteur SHA-256 commun TS/Rust |
| Rejeu | Même `deal_id` → `DealExists` ; même verrou sur un autre deal → `KeyLockUsed` ; second `claim` et `refund` après paiement → `NotFunded` | Rust `replays_are_rejected` |
| Expiration | `claim` accepté jusqu’à l’échéance incluse, refusé après (`ClaimWindowClosed`) ; `refund` refusé avant (`ClaimWindowOpen`) et accepté après | Rust `deadline_rules_…`, `claim_at_the_deadline_ledger_still_pays` |
| Échec de paiement | Solde insuffisant : tout est annulé (aucun deal, verrou non consommé, solde du contrat à 0) ; le financement réussit ensuite après réapprovisionnement | Rust `failed_payment_reverts_everything_and_can_be_retried` |
| Signature de l’agence | `fund` échoue sans autorisation de l’agence | Rust `fund_requires_the_agency_signature` |
| Visibilité avant finalité | Voir §3 | Rust `key_seen_in_a_failed_transaction_…`, `late_reveal_is_the_residual_risk_…`, `offer.check.ts` (garde vendeur) |

Totaux au 21 déc. : `pnpm test` **24/24** · `cargo test` **17/17** (+1 test e2e lancé par `pnpm e2e`) · `pnpm e2e` réussi 2 fois avec des secrets frais · `tsc` sans erreur. Suites existantes du dépôt après ajout : `pnpm test` **26/26**, `pnpm typecheck` sans erreur, `cargo test` séquestre **20/20**, `delivery` **12/12**, `zk/contract` **14/14** ; aucun fichier hors `prototype-c/` modifié (snapshots inclus).

## 3. Visibilité avant finalité

- **Côté agence, rien ne fuit avant le paiement** : le chiffré, la preuve et les engagements sont publics. Le secret `keySecret` n’apparaît dans aucune transaction avant `claim`. Le financement ne dévoile aucune donnée de déchiffrement.
- **Le secret est visible dès que la transaction `claim` est simulée ou diffusée**, même si elle échoue. Deux propriétés limitent ce risque :
  1. Le prix est déjà bloqué : l’agence n’a aucune fonction pour le retirer avant l’échéance. Un échec de `fund` ne laisse rien d’enregistré, et Amara ne révèle qu’après avoir lu un séquestre `Funded`.
  2. `claim` ne demande aucune autorisation et paie toujours le vendeur enregistré. Un secret aperçu dans le mempool peut être rejoué par n’importe qui, mais l’argent va toujours à Amara (test : tiers rejoue, solde du tiers à 0).
- **Risque résiduel démontré** : une révélation tardive (`claim` après l’échéance) échoue, alors que le secret est devenu visible. L’agence peut alors déchiffrer **et** se faire rembourser (test `late_reveal_is_the_residual_risk_key_visible_and_buyer_refunded`). Pour l’éviter, la garde `revealDecision` refuse de révéler si le séquestre n’est pas `Funded` aux termes exacts, ou s’il reste moins de `safetyLedgers` avant l’échéance. Le contrat impose aussi une fenêtre minimale de 120 ledgers. Cette protection reste côté client : rien n’empêche un vendeur imprudent de révéler trop tard.
- **Blocage par le vendeur** : si Amara ne révèle jamais, l’agence récupère son argent après l’échéance. Ses fonds restent immobilisés jusque-là.

## 4. Garanties manquantes ou partielles

1. **Confiance dans le setup (solidité)** : la phase 2 propre au circuit compte **une seule contribution**, faite localement par ce prototype et étiquetée « agency ». Quiconque connaît tous les secrets de phase 2 peut forger une preuve et vendre un chiffré vide. En production, l’agence (ou une cérémonie MPC à laquelle elle participe) doit contribuer. La phase 1 vient de la cérémonie publique Hermez pot19 (BLAKE2b-512 vérifié par `setup-groth16.ts`).
2. **Confidentialité si l’agence fabrique le setup** : Campanelli et al. (CCS 2017) montrent qu’une clé de preuve piégée peut faire fuir de l’information au prouveur. Le prototype ne vérifie pas la bonne formation de la zkey côté vendeur. Cette vérification de « subversion-ZK » n’est pas implémentée.
3. **Aucune résistance post-quantique de la confidentialité** : la preuve Groth16 sur BN254 et l’ECDH Baby Jubjub ne sont pas post-quantiques. Un adversaire qui archive le chiffré, `ephPk` et `buyerPk` (publics), puis lit `keySecret` (public après `claim`), pourra plus tard retrouver un scalaire Baby Jubjub et déchiffrer. Cela contraste avec la vitrine ML-DSA-65 de BellRelease.
4. **Aperçu révélé par conception** : l’agence voit l’aperçu 64×36 avant de payer. Seule la pleine résolution reste confidentielle.
5. **Après paiement** : l’agence peut redistribuer la photo. Aucun mécanisme cryptographique ne l’en empêche.
6. **Primitives employées** : le chiffrement Poseidon est la construction de la bibliothèque `@zk-kit/poseidon-cipher` 0.3.2 (portage MACI de la proposition de chiffrement Poseidon de Khovratovich ; référence exacte et statut d’audit à vérifier). Le circuit reprend le câblage de `PoseidonDecryptIterations` de `@zk-kit/poseidon-cipher.circom`, appliqué à `circomlib PoseidonEx(3,4)`, parce que `poseidon_old.circom` redéclare le template `Poseidon`. L’équivalence de la permutation est vérifiée (sortie identique sur un vecteur ; témoins acceptés pour des chiffrés produits par la bibliothèque JS). L’engagement du chiffré reprend la chaîne Poseidon(16) du circuit existant. Le nonce est fixe : c’est sûr seulement si la clé `K` est unique, ce qu’assurent les tirages aléatoires et l’unicité de `keyLock` dans le contrat.
7. **Non testé sur réseau** : aucune transaction testnet (exclue du mandat). La disponibilité de `poseidon_permutation` (CAP-75, numéro à vérifier) et des opérations BN254 sur le testnet Protocole 30 n’est pas vérifiée ici. Les comptes du scénario sont de type contrat pour éviter les trustlines du SAC en local. Avec de vrais comptes `G…`, il faut une trustline. **Frais non mesurés** : seuls le CPU et la mémoire du budget hôte sont relevés.
8. **Coût du prouveur** : 10 à 12 s et environ 4 à 5 Go de RAM par preuve. Cela réserve la preuve à un poste de travail, pas à un navigateur ni à un téléphone.

## 5. Mesures

| Étape | Valeur | Source |
|---|---:|---|
| Circuit `ZkcpPhoto(128,72)` | **455 200** contraintes non linéaires, 448 291 fils, 9 entrées publiques (le circuit existant seul en compte 335 943) | sortie `circom --O2` |
| Compilation | 47,4 s, pic 3,5 Go | `/usr/bin/time -l` |
| Setup Groth16 (pot19 = 524 288 contraintes max) | `newZKey` 392,5 s + contribution 47,3 s, pic 4,54 Go ; zkey 366 Mo, r1cs 198 Mo | `out/setup.log` |
| Preuve (`fullProve`, témoin compris) | **12,1 s** (run 1) · **9,8 s** (run 2) ; pic 4,0 à 5,0 Go | `pnpm e2e` |
| Vérification de l’offre par l’agence | 33 à 39 ms dans le processus déjà chaud · 188 ms à froid | e2e, `offer.check.ts` |
| Témoin refusé pour la photo retouchée (128×72) | 341 ms | e2e |
| Déchiffrement + unpack (agence) | 80 à 90 ms | e2e |
| Offre publique (preuve + 895 éléments chiffrés, JSON) | 73,9 Ko | e2e |
| Soroban `fund` (Groth16, 9 entrées + SHA-256 + transfert SAC) | **29 067 762 à 29 080 115** instructions CPU, 450 à 451 Ko de mémoire | budget testutils `soroban-env-host 30.0.1` |
| Soroban `claim` (Poseidon hôte + transfert) | **1 529 188** instructions CPU, 227 Ko | idem |
| Wasm du séquestre | 17 521 octets, 5 fonctions exportées | `stellar contract build` |
| Frais en XLM | non mesurés (aucun réseau) | — |

## 6. Choix et écarts notés

- Le paiement est préfinancé et la libération repose sur un hash-lock Poseidon vérifié par la fonction hôte. La sortie est contrôlée contre circomlibjs (`Poseidon([1])`). On évite ainsi SHA-256 dans le circuit, qui coûterait environ 30 000 contraintes de plus dans une marge de seulement 69 000 sous pot19.
- Seule la clé `K = Poseidon(ECDH, keySecret)` relie le secret révélé publiquement à l’agence. Sans ECDH, le ZKCP classique rendrait la photo publique au moment du paiement.
- Les secrets ne sont jamais écrits dans git : `buyerSk` et `ephSk` restent en mémoire. `keySecret` du run e2e passe par `out/` (ignoré) pour le test Rust. La fixture versionnée ne contient que la valeur publiée par `claim`.
- Les tests TypeScript utilisent `node:test` (fichiers `*.check.ts`) afin de rester hors de la suite vitest existante du dépôt.
