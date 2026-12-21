# BellRelease · Prototype C — vente privée de la photo d’Amara, sans dépositaire

**Extension HD (Stellar testnet, 21 déc.)** : photo réelle 1920×1080 découpée en 225 tuiles 128×72, une preuve Groth16 par tuile. Toutes sont liées au même secret de libération, à la même agence et à la vente exacte : réseau, contrat, numéro, prix et manifeste. L’agence vérifie les 225 preuves hors chaîne avant de financer un séquestre Soroban dédié (`contract-hd/`), puis déchiffre les 6 220 800 octets exacts à partir de la clé publiée par `claim`. Un prouveur natif (Rust) ramène la génération de 28,6 à 12,7 min. Vérification publique : `pnpm hd:verify`. Voir [RAPPORT-HD.md](RAPPORT-HD.md).

## Vérifier la vente HD

Depuis ce dossier, avec Node.js 24 et pnpm, exécuter `pnpm install --frozen-lockfile`, puis `pnpm hd:verify`. Internet suffit après installation. Aucun portefeuille, compilateur ni fichier privé requis. Résultat attendu sur le déploiement enregistré **28/28**, ou **29/29** si le Wasm local produit par `pnpm contract-hd:build` est présent. Son empreinte doit alors correspondre au code déployé. Les 225 preuves sont toujours vérifiées localement.

Pour la suite complète `pnpm test`, prévoir Circom 2.2.3 dans le PATH et Rust avec Cargo. Alimenter le cache avec `cargo fetch --locked --manifest-path prover/Cargo.toml` avant la compilation hors ligne du prouveur natif. Au premier lancement, la préparation Groth16 de test (puissance 14) prend plusieurs minutes. Sur un clone vierge, la suite initiale a pris 4 min 59 s sur un Mac Apple Silicon, contre 18 à 23 s avec les caches. Les deux suites HD réutilisent ensuite les mêmes clés dans `build/`. Aucun build du contrat requis.

### Maintenir la démo

`node scripts/hd-ttl.ts` lit les quatre expirations par RPC sans transaction. Au ledger 6 371 112 le 21 décembre 2026 à 18 h 53 UTC, le code restait actif jusqu’à 6 491 255, l’instance jusqu’à 6 491 256, A jusqu’à 6 491 529 et B jusqu’à 6 491 390. À 5 s par ledger (4 085 s entre les ledgers 6 370 295 et 6 371 112), la première expiration tomberait le **28 décembre vers 17 h 46 UTC**, avant la clôture du 29 à 20 h UTC. La cadence peut varier.

Contrôler chaque jour et avant chaque démo. Dès maintenant, prévoir une extension des quatre entrées par transaction testnet autorisée avant expiration, avec une marge de sept jours au-delà de la dernière évaluation prévue. Relever les nouvelles bornes et relancer `pnpm hd:verify`. Renouveler si nécessaire jusqu’à la fin du jury. Une lecture ne prolonge rien. En cas d’archivage, restaurer les entrées avant extension. Une réinitialisation du testnet impose un nouveau déploiement et de nouvelles preuves de vente.

## Historique · prototype 128 × 72

**Ce qui fonctionne (local puis Stellar testnet, 21 déc. 2026)** : Amara chiffre l’original 128×72 pour une seule agence, prouve en Groth16 que ce chiffré contient exactement l’original dont l’aperçu 2×2 a déjà été prouvé, et l’agence préfinance un séquestre Soroban qui vérifie cette preuve. Amara est payée en révélant un secret de libération. Ce secret devient public, mais seule la clé privée de l’agence permet de l’utiliser pour déchiffrer. Après paiement, l’agence récupère les 27 648 octets RGB exacts et reconstruit le fichier PNG d’origine à l’octet près (SHA-256 `4a581477…a15c`).

**Correctif d’expiration** : Amara verrouille d’abord la réclamation (`lock_claim`, signé, **sans secret**), ce qui gèle le remboursement pendant 720 ledgers. Elle ne révèle le secret qu’une fois ce verrou final, sans le faire simuler par un RPC. Une révélation retardée paie donc encore, au lieu de laisser l’agence déchiffrer et se faire rembourser.

**Testnet** : parcours complet sur une instance indépendante, [`CBEUD6Y4…3KC6`](https://stellar.expert/explorer/testnet/contract/CBEUD6Y4TLFGFX7ZW4LQG4YAT5C52CTKCJ3NKOYITUZCDYRS76EF3KC6) :
- le deal A est payé **après** son échéance grâce au verrou, avec un `claim` [inclus au ledger 6366527](https://stellar.expert/explorer/testnet/tx/bccc97f372d419b21f87251237031e538177bfc7bba711854d717b16d078ec16), et le PNG est reconstruit à l’octet près ;
- le deal B a expiré puis a été remboursé sans que son secret quitte jamais le processus ;
- 11 refus ont été observés par simulation et 1 refus est inclus sur la chaîne.

`pnpm testnet:verify` contrôle ces résultats sans aucune clé (43/43). Détails, frais et soldes : [RAPPORT.md](RAPPORT.md) §3 et §7.

**Ce qui reste à faire** : cérémonie de phase 2 à une seule contribution, aucune protection post-quantique de la confidentialité. La sécurité de l’échéance repose sur une hypothèse de disponibilité : une transaction `claim` doit être incluse dans la fenêtre de révélation. C’est une forte atténuation, pas une garantie absolue. Voir [RAPPORT.md](RAPPORT.md) §3 et §4.



Ce dossier est isolé : il ne modifie ni la démo, ni les contrats, ni les tests existants du dépôt. Il réutilise en lecture seule `zk/circuits/resize_2x2_bound_lib.circom`, `fixtures/amara-*.png` et `scripts/lib/png.ts`.

## Protocole

Paiement conditionnel à connaissance nulle (ZKCP, Maxwell 2011/2016), dans la variante « hash-lock + SNARK » analysée par Campanelli et al. (CCS 2017), avec un destinataire désigné :

1. **Agence** : publie sa clé publique Baby Jubjub `buyerPk`.
2. **Amara** (`src/seller.ts`) : tire `keySecret` (scalaire BN254) et `ephSk` (Baby Jubjub). Elle dérive `K = Poseidon(ECDH(ephSk, buyerPk).x, .y, keySecret)` et chiffre les 892 éléments de 31 octets avec le chiffrement Poseidon (`@zk-kit/poseidon-cipher`, 895 éléments). Elle prouve ensuite le circuit `ZkcpPhoto(128, 72)`.
3. **Agence** (`src/buyer.ts`) : vérifie hors chaîne la preuve, l’engagement du chiffré reçu, sa propre clé, l’aperçu montré et les termes du contrat.
4. **Séquestre Soroban** (`contract/`), `fund` : recalcule la liaison des termes, vérifie la preuve Groth16 avec une clé de vérification fixe, puis transfère le prix de l’agence vers le contrat.
5. **`lock_claim`** (Amara, sans secret) : avant l’échéance, gèle `refund` jusqu’à `reveal_deadline = ledger + 720`, une seule fois. Amara lit ce verrou dans un ledger clos, fait ses contrôles, puis construit `claim` **sans simulation RPC** : l’empreinte est calculée localement et la transaction est bornée par `reveal_deadline`.
6. **`claim`** (sans autorisation) : quiconque présente `keySecret` tel que `Poseidon(keySecret) = keyLock` avant l’échéance, ou avant `reveal_deadline` une fois verrouillé, paie Amara. Le contrat utilise la fonction hôte `poseidon_permutation` avec les constantes circomlib. En cas d’échec, on rejoue tant que la fenêtre est ouverte.
7. **`refund`** : après l’échéance, ou après `reveal_deadline` si le deal est verrouillé, un séquestre non réclamé revient à l’agence.
8. **Agence** : lit `keySecret` sur la chaîne, recalcule l’ECDH avec `buyerSk`, déchiffre et contrôle les octets.

Énoncé prouvé (9 entrées publiques : `origCommitment`, `previewCommitment`, `ctCommitment`, `keyLock`, `buyerPk[2]`, `ephPk[2]`, `offerBinding`) :

- les 27 648 octets privés sont des octets (vérification de plage), leur engagement Poseidon est `origCommitment` et leur moyenne 2×2 exacte a pour engagement `previewCommitment`. C’est le template existant `Resize2x2Bound`, réutilisé sans modification ; les deux valeurs sont identiques à `zk/public.json` ;
- le chiffré, dont l’engagement est `ctCommitment`, se déchiffre sous `K` exactement en ces octets, avec un bourrage nul et un élément d’authentification valide ;
- `ephPk = ephSk·B8` et `keyLock = Poseidon(keySecret)` ;
- `offerBinding = SHA-256(contrat, deal, vendeur, agence, jeton, prix, échéance)` avec le premier octet mis à zéro. Le contrat recalcule cette valeur : une preuve ne peut donc pas servir pour d’autres termes.

## Reproduire

Prérequis déjà présents sur la machine : Node 24 (exécution directe des fichiers `.ts`), pnpm, `circom 2.2.3`, Rust avec `soroban-sdk 30.1.0` dans le cache cargo et `stellar-cli 30.1.0` (uniquement pour produire le `.wasm`).

```bash
cd prototype-c
pnpm install --frozen-lockfile    # bibliothèques publiées : snarkjs 0.7.6, circomlib 2.0.5, circomlibjs 0.1.7, @zk-kit/poseidon-cipher 0.3.2

# Vérifications rapides, sans artefact lourd (fixture publique versionnée)
pnpm typecheck
pnpm test                         # suite complète de tests node:test (petit circuit compilé à la volée, preuve réelle 128×72 versionnée)
cargo test --offline --manifest-path contract/Cargo.toml   # 23 tests Soroban + 1 test e2e ignoré hors pnpm e2e
pnpm testnet:verify               # sans clé, 4 s mesurées : relit le testnet (RPC, Horizon en secours) et refait 43 contrôles

# Chaîne complète (environ 9 min la première fois, 4,5 à 5 Go de RAM)
pnpm circuit:build                # circom --O2 : 455 200 contraintes, environ 47 s
PTAU=/chemin/powersOfTau28_hez_final_19.ptau pnpm circuit:setup   # BLAKE2b-512 contrôlé, environ 7 min 20
node scripts/export-vk.ts         # clé de vérification → contract/src/vk.rs
pnpm e2e                          # secrets frais : preuve → vérification agence → fund/claim → déchiffrement
pnpm e2e --write-fixture          # idem, puis met à jour fixtures/offer.json et claim-reveal.json
stellar contract build --manifest-path contract/Cargo.toml       # bellrelease_zkcp.wasm (18 918 octets, SHA-256 1d2aa44f…904e)

# Nouvelle instance testnet (environ 15 min, dont 12 d’attente d’échéances ; Friendbot, comptes jetables en mémoire)
pnpm testnet:run                  # réécrit deployments/testnet.json et deployments/offer-deal-*.json

# Extension HD 1920×1080 (RAPPORT-HD.md §4 bis, §5 et §7)
cargo test --offline --manifest-path contract-hd/Cargo.toml       # 15 tests du séquestre HD isolé
pnpm hd:verify                    # sans clé : relit la vente HD testnet, revérifie les 225 preuves publiques
pnpm hd:run                       # 225 preuves fraîches en local, prouveur natif (prover/, build cargo hors ligne)
pnpm hd:testnet                   # nouvelle instance HD testnet : vente A, remboursement B, canari C
```

`pnpm testnet:verify` s’appuie sur `deployments/testnet.json`. Il vérifie notamment :
- le Wasm déployé est identique au build local ;
- chaque transaction a le statut et le ledger attendus ;
- les termes on-chain sont liés à la preuve, et la preuve Groth16 est valide ;
- les engagements sont égaux à `zk/public.json` ;
- `Poseidon(clé publiée) = keyLock` ;
- l’état final des deals est le bon et le solde du séquestre est nul ;
- quatre refus sont rejoués par simulation.

Ce script ne peut pas refaire le déchiffrement, car la clé privée de l’agence n’est pas publiée. Le testnet est réinitialisé périodiquement : les contrôles en ligne échoueront alors, mais les hashes et offres restent dans `deployments/`.

Le fichier `ptau` est celui de la cérémonie publique Hermez (pot19, `https://circom.info/powersOfTau28_hez_final_19.ptau`, 604 062 872 octets). Sur cette machine, il se trouve déjà dans `zk-comparison/a-full/work/`. Après un nouveau setup, il faut relancer `export-vk.ts` puis `pnpm e2e --write-fixture`, car la fixture est liée à la clé de vérification.

## Fichiers

| Chemin | Rôle |
|---|---|
| `circuits/zkcp_photo_lib.circom` | `ZkcpPhoto(W, H)` : relation existante + chiffrement Poseidon + ECDH + verrou de clé + liaison |
| `src/zkcp.ts` | Clés Baby Jubjub, ECDH, dérivation de `K`, scellement et ouverture |
| `src/seller.ts` | Preuve de l’offre, protocole vendeur `sellerStep` (verrou → révélation), garde `revealDecision`, reprise `retryDecision` |
| `src/chain.ts` | Clés de ledger, empreinte de `claim` et transaction construite sans simulation, décodage du deal |
| `src/testnet.ts` | Lectures RPC et enregistrement de chaque requête sortante (preuve de non-divulgation) |
| `scripts/testnet-run.ts` · `scripts/verify-testnet.ts` | Parcours testnet complet · vérification publique sans clé |
| `deployments/` | Rapport testnet public (contrat, hashes, frais, soldes, refus) et les trois offres publiques |
| `src/buyer.ts` | Vérification de l’offre par l’agence avant financement |
| `src/binding.ts` | Liaison des termes, miroir de `offer_binding` en Rust |
| `contract/src/lib.rs` | Séquestre `fund` / `lock_claim` / `claim` / `refund` / `get_deal` |
| `contract/src/groth16.rs` | Vérificateur copié de `zk/contract`, généralisé à N entrées |
| `contract/src/poseidon.rs` | `Poseidon(1)` circomlib sur la fonction hôte Soroban |
| `fixtures/` | Scénario, clé de vérification et offre publique réelle. Aucune clé privée. `claim-reveal.json` contient la valeur que `claim` publie, inutilisable sans la clé de l’agence, qui a été détruite. |
| `build/`, `out/` | Artefacts lourds et sorties de run, ignorés par git (zkey 366 Mo, r1cs 198 Mo) |
