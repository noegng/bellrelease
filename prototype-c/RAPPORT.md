# Rapport · Prototype C de BellRelease sans dépositaire (ZKCP Groth16 + Soroban préfinancé)

> 21 déc. 2026 · exécution locale (soroban-sdk 30.1.0 testutils) puis **parcours complet sur Stellar testnet** (Protocole 30, comptes Friendbot éphémères, aucun fonds réel, aucun mainnet) · machine Apple Silicon, 10 cœurs, 24 Go.
> Mesures brutes : [results/measures.json](results/measures.json) (local), [deployments/testnet.json](deployments/testnet.json) (testnet). Reproduction : [README.md](README.md). Vérification sans clé : `pnpm testnet:verify` (43/43 le 21 déc. 2026).

## 1. Verdict

**Le prototype fonctionne de bout en bout sur l’image entière 128×72, avec des secrets frais à chaque run.** Une seule preuve Groth16 (455 200 contraintes) relie le chiffré publié, l’original RGB canonique et l’aperçu 2×2 Poseidon déjà prouvé dans `zk/`. Les engagements sont identiques à `zk/public.json`. Le séquestre Soroban vérifie cette preuve au financement (29,1 M d’instructions, 29 % du plafond de 100 M), puis paie Amara contre la révélation du secret de libération (1,5 M d’instructions). L’agence récupère les **27 648 octets RGB identiques** à l’original et **reconstruit le fichier PNG à l’octet près** (SHA-256 `4a58147732d0…a15c`, valeur égale à celle de `fixtures/amara-original.png`). Le dépositaire n’est plus nécessaire.

**Correctif d’expiration et testnet (21 déc., §3 et §7)** : avant, le secret devenait visible dès la simulation ou la diffusion de `claim`, et une révélation tardive laissait l’agence déchiffrer **puis** se faire rembourser. Désormais, Amara appelle d’abord `lock_claim` (signé, **sans secret**) avant l’échéance, ce qui gèle le remboursement pendant 720 ledgers (≈ 1 h). Elle ne révèle qu’après avoir lu ce verrou dans un ledger clos et passé neuf contrôles, sans aucune simulation RPC du secret. Sur le contrat testnet `CBEUD6Y4…3KC6`, la révélation d’A a été incluse au ledger 6366527, **après** l’échéance initiale (6366525). Le remboursement demandé entre-temps a été refusé (`ClaimWindowOpen`), et l’agence a reconstruit le PNG à l’octet près. Le deal B a expiré puis a été remboursé sans que son secret quitte jamais le processus (0 requête sur 29, 0 transaction sur 10, 0 événement sur 7).

**Ce que le correctif ne garantit pas** : il réduit le risque à une hypothèse de disponibilité explicite, sans garantie absolue. Si aucune transaction `claim` n’est incluse avant la fin de la fenêtre de révélation (≥ 60 ledgers de marge exigés, 584 observés), le secret est public et l’agence peut se faire rembourser (§3).

**Ce qui manque pour une garantie réelle** (§4) : une cérémonie de phase 2 à laquelle l’agence contribue, une confidentialité post-quantique et l’hypothèse de disponibilité ci-dessus.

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
| Expiration | `claim` accepté jusqu’à l’échéance incluse, refusé après (`ClaimWindowClosed`) ; `refund` refusé avant (`ClaimWindowOpen`) et accepté après | Rust `deadline_rules_…`, `claim_at_the_deadline_ledger_still_pays` ; testnet deal B |
| Verrou avant révélation | `lock_claim` exige la signature du vendeur, est accepté jusqu’à l’échéance incluse, refusé après (`ClaimWindowClosed`) et une seule fois (`NotFunded`). Il fixe `reveal_deadline = ledger + 720`. Pendant cette fenêtre, `refund` est refusé et `claim` paie jusqu’à `reveal_deadline` inclus. `refund` est accepté à `reveal_deadline + 1`. | Rust `lock_freezes_refund_…`, `lock_is_refused_after_…`, `reveal_window_boundaries`, `claim_on_the_last_ledger_…`, `lock_requires_the_seller_signature_…` ; testnet deal A |
| Paiement échoué ou retardé | Un `claim` échoué (mauvaise clé) ne change rien. Un `claim` correct rejoué plus tard, après l’échéance initiale, par n’importe qui, paie Amara seule. Côté client, `retryDecision` relance tant que la fenêtre est ouverte. | Rust `failed_or_delayed_claim_…`, `lock-reveal.check.ts` ; testnet : `claim` de B avec une mauvaise clé, inclus en échec, séquestre inchangé |
| Échec de paiement | Solde insuffisant : tout est annulé (aucun deal, verrou non consommé, solde du contrat à 0) ; le financement réussit ensuite après réapprovisionnement | Rust `failed_payment_reverts_everything_and_can_be_retried` |
| Signature de l’agence | `fund` échoue sans autorisation de l’agence | Rust `fund_requires_the_agency_signature` |
| Visibilité avant finalité | Voir §3 | Rust `key_seen_in_a_failed_transaction_…`, `late_reveal_is_the_residual_risk_…`, `offer.check.ts` et `lock-reveal.check.ts` (garde vendeur), `claim-tx.check.ts` (transaction sans simulation) |

Totaux après correctif (21 déc.) : `pnpm test` **34/34** · `cargo test` **23/23** (+1 e2e) · `pnpm typecheck` sans erreur · `pnpm testnet:verify` **43/43**. Suites existantes du dépôt, relancées après correctif : vitest **26/26**, `typecheck` sans erreur, séquestre **20/20**, `delivery` **12/12**, `zk/contract` **14/14**.

Totaux au 21 déc. avant correctif : `pnpm test` **24/24** · `cargo test` **17/17** (+1 test e2e lancé par `pnpm e2e`) · `pnpm e2e` réussi 2 fois avec des secrets frais · `tsc` sans erreur. Suites existantes du dépôt après ajout : `pnpm test` **26/26**, `pnpm typecheck` sans erreur, `cargo test` séquestre **20/20**, `delivery` **12/12**, `zk/contract` **14/14** ; aucun fichier hors `prototype-c/` modifié (snapshots inclus).

## 3. Visibilité avant finalité et échéance

**Problème (avant correctif).** Le secret `keySecret` voyage en clair dans les arguments de `claim`. Il devient visible pour l’opérateur RPC dès une simulation, puis pour les validateurs et le public dès la diffusion, **même si la transaction échoue**. Un `claim` arrivé après l’échéance échoue, mais l’agence peut alors déchiffrer **et** se faire rembourser. Le test `late_reveal_is_the_residual_risk_key_visible_and_buyer_refunded` reste vert : ce chemin existe encore pour un vendeur qui révèle sans verrou.

**Mécanismes repris.** Le séquestre reste un contrat à hash-lock et délai (HTLC, BIP-199, comme dans les échanges atomiques). On y ajoute deux règles éprouvées :
- **Marge de sécurité avant expiration.** Le vendeur ne révèle pas si la fin de fenêtre est trop proche, comme le `cltv_expiry_delta` des canaux Lightning (BOLT #2).
- **Délai fixe déclenché par une transaction publique finalisée.** Ce principe vient des périodes de contestation des canaux de paiement. Ici, `lock_claim` ne contient aucun secret et suspend le remboursement pendant `REVEAL_WINDOW = 720` ledgers, une seule fois par deal.

Aucune primitive nouvelle.

**Protocole vendeur** (`sellerStep`, `retryDecision` dans `src/seller.ts`, appliqué par `scripts/testnet-run.ts`) :
1. Lire le deal sur un ledger clos (`getLedgerEntries`, aucun secret). Le deal doit être `Funded`, avec les termes et le `keyLock` exacts de l’offre. Sinon, arrêt. Un financement échoué ne laisse aucun deal (`Missing`), donc aucune révélation.
2. Appeler `lock_claim`, signé par le vendeur et sans secret. Cet appel peut être tenté jusqu’au dernier ledger de la fenêtre. Après l’échéance, il est refusé (`ClaimWindowClosed`) et rien n’est divulgué.
3. Attendre l’inclusion. Sur Stellar, un ledger clos par SCP est final, sans réorganisation. Relire ensuite `ClaimLocked` et `reveal_deadline`.
4. Avant de divulguer, faire les contrôles enregistrés dans `deployments/testnet.json` → `deals.A.preReveal` :
   - le garde vendeur répond `reveal`, avec une marge ≥ 60 ledgers ;
   - le Wasm déployé est le build local ;
   - le séquestre détient le prix ;
   - le compte vendeur est actif ;
   - l’empreinte construite localement est identique à celle simulée sur le deal canari C ;
   - les ressources couvrent deux fois celles du canari ;
   - une simulation de `claim` avec une **mauvaise** clé renvoie `WrongKey`, ce qui prouve que le Poseidon hôte s’exécute ;
   - aucune requête RPC antérieure ne contient le secret.
5. Construire `claim` **sans simulation** (`buildClaimTx`, fonction pure). L’empreinte est calculée à partir des clés de ledger connues, et `ledgerBounds.maxLedger = reveal_deadline`.
6. Reprendre en cas d’échec. Si la transaction est rejetée, échoue ou n’est pas incluse, `retryDecision` relit l’état. Tant que la fenêtre est ouverte, on resimule, ce qui ne coûte plus rien en secret puisque la clé est déjà exposée, puis on resoumet avec des frais plus élevés. `claim` est sans autorisation : n’importe qui peut terminer le paiement, qui va toujours au vendeur enregistré.

**Ce qui est garanti, et sous quelle hypothèse.** Après un verrou final, l’agence ne peut pas se faire rembourser avant `reveal_deadline + 1`, et toute transaction `claim` incluse d’ici là paie Amara. La situation « clé publique et agence remboursée » exige donc qu’**aucune** transaction `claim`, d’Amara ou d’un tiers, ne soit incluse pendant la marge restante. Cette marge vaut au moins 60 ledgers au moment de la divulgation ; 584 ont été observés sur testnet. C’est une **hypothèse de disponibilité et d’inclusion**, pas une garantie absolue. Sans tiers de confiance, l’échange équitable est impossible (Pagnia et Gärtner, 1999) ; la chaîne joue ce rôle seulement si elle reste vivante.

**Risques résiduels :**
- **Indisponibilité ou censure** du réseau, ou de tous les accès RPC du vendeur, pendant toute la fenêtre (≈ 1 h), ou frais de congestion non suivis. Pour l’atténuer, soumettre via plusieurs RPC et relever les frais à chaque reprise.
- **L’opérateur RPC voit le secret dès `sendTransaction`**, quelques secondes avant l’inclusion. C’est sans effet tant que le remboursement est gelé.
- **Le contrat accepte encore un `claim` direct depuis `Funded`**, pour rester rétrocompatible. Seul le client protège donc un vendeur qui révèle sans verrou.
- **Immobilisation des fonds** : un vendeur qui verrouille sans jamais révéler immobilise les fonds de l’agence au plus 720 ledgers de plus, une seule fois.
- **Limites de ressources fixes** (`CLAIM_RESOURCES`), calibrées sur testnet le 21 déc. Un vote modifiant les coûts réseau pourrait faire échouer un `claim` non simulé **après** divulgation. La reprise simulée dans la fenêtre l’atténue. Le premier essai testnet s’est d’ailleurs arrêté **avant** toute divulgation sur ce contrôle (§7).
- **TTL et archivage** des entrées persistantes : non traités au-delà des délais courts de la démo.
- **Côté agence, rien ne fuit avant le paiement** : chiffré, preuve et engagements sont publics, et le financement ne dévoile aucune donnée de déchiffrement. Si Amara ne verrouille jamais, l’agence récupère son argent après l’échéance.

## 4. Garanties manquantes ou partielles

1. **Confiance dans le setup (solidité)** : la phase 2 propre au circuit compte **une seule contribution**, faite localement par ce prototype et étiquetée « agency ». Quiconque connaît tous les secrets de phase 2 peut forger une preuve et vendre un chiffré vide. En production, l’agence (ou une cérémonie MPC à laquelle elle participe) doit contribuer. La phase 1 vient de la cérémonie publique Hermez pot19 (BLAKE2b-512 vérifié par `setup-groth16.ts`).
2. **Confidentialité si l’agence fabrique le setup** : Campanelli et al. (CCS 2017) montrent qu’une clé de preuve piégée peut faire fuir de l’information au prouveur. Le prototype ne vérifie pas la bonne formation de la zkey côté vendeur. Cette vérification de « subversion-ZK » n’est pas implémentée.
3. **Aucune résistance post-quantique de la confidentialité** : la preuve Groth16 sur BN254 et l’ECDH Baby Jubjub ne sont pas post-quantiques. Un adversaire qui archive le chiffré, `ephPk` et `buyerPk` (publics), puis lit `keySecret` (public après `claim`), pourra plus tard retrouver un scalaire Baby Jubjub et déchiffrer. Cela contraste avec la vitrine ML-DSA-65 de BellRelease.
4. **Aperçu révélé par conception** : l’agence voit l’aperçu 64×36 avant de payer. Seule la pleine résolution reste confidentielle.
5. **Après paiement** : l’agence peut redistribuer la photo. Aucun mécanisme cryptographique ne l’en empêche.
6. **Primitives employées** : le chiffrement Poseidon est la construction de la bibliothèque `@zk-kit/poseidon-cipher` 0.3.2 (portage MACI de la proposition de chiffrement Poseidon de Khovratovich ; référence exacte et statut d’audit à vérifier). Le circuit reprend le câblage de `PoseidonDecryptIterations` de `@zk-kit/poseidon-cipher.circom`, appliqué à `circomlib PoseidonEx(3,4)`, parce que `poseidon_old.circom` redéclare le template `Poseidon`. L’équivalence de la permutation est vérifiée (sortie identique sur un vecteur ; témoins acceptés pour des chiffrés produits par la bibliothèque JS). L’engagement du chiffré reprend la chaîne Poseidon(16) du circuit existant. Le nonce est fixe : c’est sûr seulement si la clé `K` est unique, ce qu’assurent les tirages aléatoires et l’unicité de `keyLock` dans le contrat.
7. **Testnet, avec ses limites** (§7) : la fonction hôte Poseidon et les opérations BN254 fonctionnent sur le testnet Protocole 30. Poseidon a été vérifiée par un `claim` réel sur le deal canari ; le numéro de CAP reste à vérifier. Les paiements utilisent le SAC du XLM natif vers des comptes `G…`, sans trustline. Le testnet est réinitialisé périodiquement : les preuves en ligne disparaîtront alors, mais `deployments/` garde les hashes et les offres publiques. Un seul parcours complet réussi, ce n’est pas une campagne de fiabilité.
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
| Soroban `claim` (Poseidon hôte + transfert) | **1 529 188** instructions CPU, 227 Ko (contrat exécuté en natif, sans VM Wasm : sous-estime) | idem |
| Wasm du séquestre | 17 521 octets, 5 fonctions exportées · **18 918 octets, 6 fonctions** après `lock_claim` (SHA-256 `1d2aa44f…904e`) | `stellar contract build` |
| Testnet `fund` (simulation) | 31,19 à 31,21 M instructions | `deployments/testnet.json` |
| Testnet `claim` canari (simulation) | 3,12 M instructions, 144 o lus, 1 360 o écrits, 48 151 stroops de ressources minimales | idem |
| Frais réellement prélevés (testnet) | `fund` 0,093 à 0,173 XLM · `lock_claim` 0,0011 · `claim` non simulé 0,0044 · `claim` canari 0,0039 · `refund` 0,0008 · `claim` en échec 0,0016 XLM | `feeCharged` des transactions incluses, relu par RPC |

## 6. Choix et écarts notés

- Le paiement est préfinancé et la libération repose sur un hash-lock Poseidon vérifié par la fonction hôte. La sortie est contrôlée contre circomlibjs (`Poseidon([1])`). On évite ainsi SHA-256 dans le circuit, qui coûterait environ 30 000 contraintes de plus dans une marge de seulement 69 000 sous pot19.
- Seule la clé `K = Poseidon(ECDH, keySecret)` relie le secret révélé publiquement à l’agence. Sans ECDH, le ZKCP classique rendrait la photo publique au moment du paiement.
- Les secrets ne sont jamais écrits dans git : `buyerSk` et `ephSk` restent en mémoire. `keySecret` du run e2e passe par `out/` (ignoré) pour le test Rust. La fixture versionnée ne contient que la valeur publiée par `claim`.
- Les tests TypeScript utilisent `node:test` (fichiers `*.check.ts`) afin de rester hors de la suite vitest existante du dépôt.

## 7. Parcours testnet du 21 déc. 2026 (instance indépendante)

Contrat [`CBEUD6Y4TLFGFX7ZW4LQG4YAT5C52CTKCJ3NKOYITUZCDYRS76EF3KC6`](https://stellar.expert/explorer/testnet/contract/CBEUD6Y4TLFGFX7ZW4LQG4YAT5C52CTKCJ3NKOYITUZCDYRS76EF3KC6), Wasm SHA-256 `1d2aa44f910b6e55c1eb2f796dcbf2352e679f0f3877ec0d2f785b87fc11904e` (identique au build local), testnet `Test SDF Network ; September 2015`, protocole 30, RPC 30.0.1, core 30.0.0. Quatre comptes Friendbot jetables, dont les clés privées sont restées en mémoire. Paiement en XLM natif (SAC `CDLZFC3S…CYSC`). Rapport complet : [deployments/testnet.json](deployments/testnet.json). Offres publiques : `deployments/offer-deal-{1,2,3}.json`.

**Transactions incluses** (statut relu par `getTransaction`, frais = `feeCharged`) :

| Ledger | Transaction | Statut | Frais (stroops) |
|---:|---|---|---:|
| 6366377 | [upload Wasm](https://stellar.expert/explorer/testnet/tx/af9eacba4416c58004f44037090fdfeea222807189a35363f0f024fbdc201f36) | SUCCESS | 47 878 |
| 6366378 | [création du contrat](https://stellar.expert/explorer/testnet/tx/ba30a852f48b80193358a339b1d27b313afb2a775f15c15486d59cadaa8e2179) | SUCCESS | 91 071 |
| 6366381 | [`fund` B, 10 XLM](https://stellar.expert/explorer/testnet/tx/769d6ca2298c1e60355e615b7e14dd7465e4de12679163e5d739248cdb538b22) | SUCCESS | 1 728 560 |
| 6366384 | [`fund` C canari, 1 XLM](https://stellar.expert/explorer/testnet/tx/12f4df2902bb54d77f26c98e9c4a8100fcc82a223c9d8c5c324616c5196eec0c) | SUCCESS | 931 441 |
| 6366385 | [`claim` C canari (secret public par conception)](https://stellar.expert/explorer/testnet/tx/1fac440e73dd122d1c3d6b1db08f4fb9fdbfcda15929d86809dd08124a577f3d) | SUCCESS | 38 857 |
| 6366388 | [`fund` A, 25 XLM, preuve 128×72](https://stellar.expert/explorer/testnet/tx/65ac17dae99c3f6432313f9761a66522b5b33b83f2f04a987f983e7b477714a9) | SUCCESS | 931 441 |
| 6366389 | [`claim` B par un tiers avec une mauvaise clé](https://stellar.expert/explorer/testnet/tx/5f43d6f852144e7f311b3616a6134daa9e85be5477558edf926a034642535560) | **FAILED** (attendu), séquestre inchangé | 16 225 |
| 6366390 | [`lock_claim` A, sans secret](https://stellar.expert/explorer/testnet/tx/e92154cefc4b94bcf487d98515d4628e65e0061043e389872a05448db227ed93) → `reveal_deadline` 6367110 | SUCCESS | 10 622 |
| 6366521 | [`refund` B après échéance (6366518)](https://stellar.expert/explorer/testnet/tx/816a0f097d4ba3cefa9d28d4fbc2177fbe9b1173c1623ec8c654ff0cec4d09b3) | SUCCESS | 8 230 |
| 6366527 | [`claim` A, empreinte faite main, sans simulation](https://stellar.expert/explorer/testnet/tx/bccc97f372d419b21f87251237031e538177bfc7bba711854d717b16d078ec16), après l’échéance 6366525 | SUCCESS, 1ʳᵉ tentative | 43 538 |

**Refus observés par simulation** (rien n’est signé ni inclus) :
- `fund` A rejoué → `DealExists` (#3) ;
- même verrou sous un autre identifiant → `KeyLockUsed` (#4) ;
- `refund` A avant l’échéance → `ClaimWindowOpen` (#13) ;
- second `lock_claim` A → `NotFunded` (#10) ;
- `lock_claim` B par l’agence en mode d’autorisation `enforce` → `Error(Auth, InvalidAction)` ;
- `claim` A avec une mauvaise clé → `WrongKey` (#12) ;
- `lock_claim` B après son échéance → `ClaimWindowClosed` (#11) ;
- `refund` B rejoué → `NotFunded` ;
- **`refund` A après l’échéance, pendant le verrou → `ClaimWindowOpen` (#13), ledger 6366526** ;
- `claim` A rejoué avec la clé publiée → `NotFunded` ;
- `refund` A après paiement → `NotFunded`.

`pnpm testnet:verify` rejoue aujourd’hui les quatre derniers refus encore possibles.

**Déchiffrement.** L’agence lit `key_secret` dans l’entrée du deal A (`getLedgerEntries`), déchiffre en 112 ms et obtient 27 648 octets RGB identiques. Le SHA-256 RGB vaut `2ead5353…2d76` et le PNG reconstruit est identique au fichier : `4a58147732d0f262b0d47c1e6c50b6413958ebc40c6cc1b8a8f1127a6179a15c`. Une autre clé d’agence échoue. Ce déchiffrement exact est constaté côté agence. Le public peut vérifier que la preuve Groth16 lie ce chiffré à l’original et à l’aperçu de `zk/public.json` pour ces termes on-chain, et que `Poseidon(clé publiée) = keyLock`. Il ne peut pas refaire le déchiffrement : la clé de l’agence n’est pas publiée.

**Non-divulgation de B.** La clé de B n’apparaît dans aucune des 29 requêtes RPC (19 simulations, 10 soumissions), dans aucune des 10 transactions incluses (enveloppe, résultat, métadonnées) ni dans aucun des 7 événements du contrat. `key_secret` reste vide. La clé d’A n’apparaît dans aucune requête antérieure à la décision de révéler. Elle apparaît pour la première fois dans la soumission du `claim` A.

**Comptabilité exacte** (soldes relus par RPC, ledgers 6366376 → 6366527) :
- Amara : +25,9906983 XLM, soit 25 + 1 − 0,0093017 de frais ;
- agence : −26,3599672 XLM, soit −25 − 1 − 0,3599672 de frais, les 10 XLM de B étant revenus ;
- tiers : −0,0016225 XLM de frais ;
- séquestre : 0.

Chaque écart est égal à la somme des `feeCharged` du compte. La limite de ressources du `claim` non simulé valait 2 000 000 stroops. Seuls 43 538 ont été prélevés : la part inutilisée est rendue.

**Premier essai interrompu avant divulgation.** Sur le contrat `CDTSKZPJ…OBZJ`, le contrôle « ressources ≥ 2 × canari » a échoué. Le canari consommait 3,13 M instructions, contre 1,53 M mesurées en local hors VM Wasm, et le plafond était alors de 6 M. Le script s’est arrêté avant de créer le deal A. Le secret de B et celui d’A n’ont jamais été émis. Les 11 XLM testnet de B et C restent dans ce contrat abandonné, remboursables sans autorisation après leur échéance. Le plafond est passé à 10 M (journal : `out/testnet-run-aborted-1.log`, non versionné).

