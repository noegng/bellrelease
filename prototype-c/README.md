# BellRelease · Prototype C — vente privée de la photo d’Amara, sans dépositaire

**Ce qui fonctionne (local, 21 déc. 2026)** : Amara chiffre l’original 128×72 pour une seule agence, prouve en Groth16 que ce chiffré contient exactement l’original dont l’aperçu 2×2 a déjà été prouvé, et l’agence préfinance un séquestre Soroban qui vérifie cette preuve. Amara est payée en révélant un secret de libération. Ce secret devient public, mais seule la clé privée de l’agence permet de l’utiliser pour déchiffrer. Après paiement, l’agence récupère les 27 648 octets RGB exacts et reconstruit le fichier PNG d’origine à l’octet près (SHA-256 `4a581477…a15c`).

**Ce qui reste à faire** : aucune transaction testnet (exclue du mandat), cérémonie de phase 2 à une seule contribution, aucune protection post-quantique de la confidentialité. Voir [RAPPORT.md](RAPPORT.md) §4 pour le détail des garanties manquantes.

Ce dossier est isolé : il ne modifie ni la démo, ni les contrats, ni les tests existants du dépôt. Il réutilise en lecture seule `zk/circuits/resize_2x2_bound_lib.circom`, `fixtures/amara-*.png` et `scripts/lib/png.ts`.

## Protocole

Paiement conditionnel à connaissance nulle (ZKCP, Maxwell 2011/2016), dans la variante « hash-lock + SNARK » analysée par Campanelli et al. (CCS 2017), avec un destinataire désigné :

1. **Agence** : publie sa clé publique Baby Jubjub `buyerPk`.
2. **Amara** (`src/seller.ts`) : tire `keySecret` (scalaire BN254) et `ephSk` (Baby Jubjub). Elle dérive `K = Poseidon(ECDH(ephSk, buyerPk).x, .y, keySecret)` et chiffre les 892 éléments de 31 octets avec le chiffrement Poseidon (`@zk-kit/poseidon-cipher`, 895 éléments). Elle prouve ensuite le circuit `ZkcpPhoto(128, 72)`.
3. **Agence** (`src/buyer.ts`) : vérifie hors chaîne la preuve, l’engagement du chiffré reçu, sa propre clé, l’aperçu montré et les termes du contrat.
4. **Séquestre Soroban** (`contract/`), `fund` : recalcule la liaison des termes, vérifie la preuve Groth16 avec une clé de vérification fixe, puis transfère le prix de l’agence vers le contrat.
5. **`claim`** (sans autorisation) : quiconque présente `keySecret` tel que `Poseidon(keySecret) = keyLock` avant l’échéance paie Amara. Le contrat utilise la fonction hôte `poseidon_permutation` avec les constantes circomlib.
6. **`refund`** : après l’échéance, un séquestre non réclamé revient à l’agence.
7. **Agence** : lit `keySecret` sur la chaîne, recalcule l’ECDH avec `buyerSk`, déchiffre et contrôle les octets.

Énoncé prouvé (9 entrées publiques : `origCommitment`, `previewCommitment`, `ctCommitment`, `keyLock`, `buyerPk[2]`, `ephPk[2]`, `offerBinding`) :

- les 27 648 octets privés sont des octets (vérification de plage), leur engagement Poseidon est `origCommitment` et leur moyenne 2×2 exacte a pour engagement `previewCommitment`. C’est le template existant `Resize2x2Bound`, réutilisé sans modification ; les deux valeurs sont identiques à `zk/public.json` ;
- le chiffré, dont l’engagement est `ctCommitment`, se déchiffre sous `K` exactement en ces octets, avec un bourrage nul et un élément d’authentification valide ;
- `ephPk = ephSk·B8` et `keyLock = Poseidon(keySecret)` ;
- `offerBinding = SHA-256(contrat, deal, vendeur, agence, jeton, prix, échéance)` avec le premier octet mis à zéro. Le contrat recalcule cette valeur : une preuve ne peut donc pas servir pour d’autres termes.

## Reproduire

Prérequis déjà présents sur la machine : Node 24 (exécution directe des fichiers `.ts`), pnpm, `circom 2.2.3`, Rust avec `soroban-sdk 30.1.0` dans le cache cargo et `stellar-cli 30.1.0` (uniquement pour produire le `.wasm`).

```bash
cd prototype-c
pnpm install                      # bibliothèques publiées : snarkjs 0.7.6, circomlib 2.0.5, circomlibjs 0.1.7, @zk-kit/poseidon-cipher 0.3.2

# Vérifications rapides, sans artefact lourd (fixture publique versionnée)
pnpm typecheck
pnpm test                         # 24 tests node:test (petit circuit compilé à la volée, preuve réelle 128×72 versionnée)
cargo test --offline --manifest-path contract/Cargo.toml   # 17 tests Soroban + 1 test e2e ignoré hors pnpm e2e

# Chaîne complète (environ 9 min la première fois, 4,5 à 5 Go de RAM)
pnpm circuit:build                # circom --O2 : 455 200 contraintes, environ 47 s
PTAU=/chemin/powersOfTau28_hez_final_19.ptau pnpm circuit:setup   # BLAKE2b-512 contrôlé, environ 7 min 20
node scripts/export-vk.ts         # clé de vérification → contract/src/vk.rs
pnpm e2e                          # secrets frais : preuve → vérification agence → fund/claim → déchiffrement
pnpm e2e --write-fixture          # idem, puis met à jour fixtures/offer.json et claim-reveal.json
stellar contract build --manifest-path contract/Cargo.toml       # bellrelease_zkcp.wasm (17 521 octets)
```

Le fichier `ptau` est celui de la cérémonie publique Hermez (pot19, `https://circom.info/powersOfTau28_hez_final_19.ptau`, 604 062 872 octets). Sur cette machine, il se trouve déjà dans `zk-comparison/a-full/work/`. Après un nouveau setup, il faut relancer `export-vk.ts` puis `pnpm e2e --write-fixture`, car la fixture est liée à la clé de vérification.

## Fichiers

| Chemin | Rôle |
|---|---|
| `circuits/zkcp_photo_lib.circom` | `ZkcpPhoto(W, H)` : relation existante + chiffrement Poseidon + ECDH + verrou de clé + liaison |
| `src/zkcp.ts` | Clés Baby Jubjub, ECDH, dérivation de `K`, scellement et ouverture |
| `src/seller.ts` | Preuve de l’offre et garde `revealDecision` avant toute révélation |
| `src/buyer.ts` | Vérification de l’offre par l’agence avant financement |
| `src/binding.ts` | Liaison des termes, miroir de `offer_binding` en Rust |
| `contract/src/lib.rs` | Séquestre `fund` / `claim` / `refund` / `get_deal` |
| `contract/src/groth16.rs` | Vérificateur copié de `zk/contract`, généralisé à N entrées |
| `contract/src/poseidon.rs` | `Poseidon(1)` circomlib sur la fonction hôte Soroban |
| `fixtures/` | Scénario, clé de vérification et offre publique réelle. Aucune clé privée. `claim-reveal.json` contient la valeur que `claim` publie, inutilisable sans la clé de l’agence, qui a été détruite. |
| `build/`, `out/` | Artefacts lourds et sorties de run, ignorés par git (zkey 366 Mo, r1cs 198 Mo) |
