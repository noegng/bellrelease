# BellRelease · Prototype C — vente privée de la photo d’Amara, sans dépositaire

**Extension HD (Stellar testnet, 21 déc.)** : photo réelle 1920×1080 découpée en 225 tuiles 128×72, une preuve Groth16 par tuile. Toutes sont liées au même secret de libération, à la même agence et à la vente exacte : réseau, contrat, numéro, prix et manifeste. L’agence vérifie les 225 preuves hors chaîne avant de financer un séquestre Soroban dédié (`contract-hd/`), puis déchiffre les 6 220 800 octets exacts à partir de la clé publiée par `claim`. Un prouveur natif (Rust) ramène la génération de 28,6 à 12,7 min sous forte charge externe (et 6,2 min sur une seconde scène texturée 1920×1080 sous charge initiale plus basse, `results/hd-measures-native-second.json`). Vérification publique : `pnpm hd:verify`. Voir [RAPPORT-HD.md](RAPPORT-HD.md) et les mentions de licences tierces ([../THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md), notamment les dépendances GPL-3.0 `circomlib`, `circomlibjs` et `snarkjs`).

## Vérifier la vente HD

Depuis ce dossier, avec Node.js 24 et pnpm, exécuter `pnpm install --frozen-lockfile`, puis `pnpm hd:verify`. Internet suffit après installation. Aucun portefeuille, compilateur ni fichier privé requis. Si le Wasm local produit par `pnpm contract-hd:build` est présent, le vérificateur compare son empreinte au code déployé. Les 225 preuves sont toujours vérifiées localement.

Pour la suite complète `pnpm test`, prévoir Circom 2.2.3 dans le PATH et Rust avec Cargo. Alimenter le cache avec `cargo fetch --locked --manifest-path prover/Cargo.toml` avant la compilation hors ligne du prouveur natif. Au premier lancement, la préparation Groth16 de test (puissance 14) prend plusieurs minutes. Sur un clone vierge, la suite initiale a pris 4 min 59 s sur un Mac Apple Silicon, contre 18 à 23 s avec les caches. Les deux suites HD réutilisent ensuite les mêmes clés dans `build/`. Aucun build du contrat requis.

## Essayer avec votre propre photo (local, hors ligne)

La commande `pnpm hd:try` réutilise `scripts/hd-run.ts` et le flux de preuves HD existant (`createHdOffer` → `verifyHdOffer` + refus → révélation simulée → `openHdOffer`), en isolant toutes les sorties hors git et sans toucher au fichier d’origine.

```bash
# 1. Contrôle rapide sans prouver (format, dimensions, prérequis, temps estimé)
pnpm hd:try /chemin/vers/ma-photo.png --check

# 2. Essai direct sur un PNG RGB 8 bits non entrelacé (dimensions multiples de 128×72)
pnpm hd:try /chemin/vers/ma-photo.png

# 3. Photo JPEG, HEIC, PNG RGBA (alpha) ou autre taille : prépare une copie isolée sans modifier l’original
pnpm hd:try /chemin/vers/ma-photo.jpg --fit quick        # 256×144 (4 tuiles, ≈ 10 à 15 s)
pnpm hd:try /chemin/vers/ma-photo.jpg --fit 1920x1080    # 1920×1080 (225 tuiles, ≈ 9 à 13 min)
```

`HD_PHOTO=/chemin/vers/ma-photo.png pnpm hd:run` utilise le même mode isolé et n’écrase plus `out/hd/` ni `results/`.

**Ce qui est prouvé et ce qui ne l’est pas :**
- **Prouvé localement** : les tuiles chiffrées correspondent exactement aux octets RGB dont la moyenne par blocs 8×8 donne l’aperçu généré, les offres altérées sont refusées, et seule la clé privée d’agence correspondante récupère les octets RGB identiques après révélation.
- **Non prouvé / simulé** : **aucune requête réseau, aucune vente Stellar testnet** — la paire de clés agence, les termes de vente (`fixtures/scenario.json`) et la révélation de la clé (`claim`) sont simulés en mémoire. Comme pour la vente réelle, les preuves n’attestent ni les détails perdus par la réduction 8×8, ni l’auteur ou l’authenticité de la scène.
- **Original intact** : la photo fournie n’est jamais modifiée. Avec `--fit`, une copie convertie/recadrée est écrite uniquement dans le dossier de sortie isolé ; la preuve porte alors sur les octets RGB de cette copie.
- **Sortie isolée hors git** : chaque essai écrit dans `out/user-runs/<horodatage>-<nom>/` (`offer.json`, `preview-*.png`, `decrypted-*.png`, `report.json`), déjà ignoré par `.gitignore`. `--out` refuse tout chemin suivi par git ainsi que `out/hd/`.
- **Aucun secret affiché ni écrit** : ni `keySecret`, ni la clé privée agence, ni la clé éphémère ne figurent dans le journal ou les fichiers générés.

**Prérequis (une seule fois sur un clone neuf) :**
- Node.js 24, `pnpm install --frozen-lockfile`, Circom 2.2.3 et Rust/Cargo (ou `HD_PROVER=legacy` sans Rust, plus lent et ≈ 5,2 Go RAM par processus).
- Les artefacts du circuit `ZkcpTile(128, 72, 3)` (`build/zkcp_tile_128x72/`, dont la `zkey` de 322 Mo) ne sont pas dans git. Deux options sur un clone neuf, depuis `prototype-c`.

**Option rapide · [clé publique de la démo](https://github.com/noegng/bellrelease/releases/tag/hd-proving-key-v1)**. Les commandes suivantes vérifient le téléchargement avant de le placer dans le dossier du circuit. Utiliser un dossier neuf pour conserver toute autre clé locale.

```bash
set -e
pnpm hd:build
key=zkcp_tile_128x72_final.zkey
curl -fL "https://github.com/noegng/bellrelease/releases/download/hd-proving-key-v1/$key" -o "$key"
echo "bacb18c14d39faeb17fa4a133252d394a2b094a1e1f2e02ca7dc0fdbc371db95  $key" | shasum -a 256 -c -
mv -n "$key" build/zkcp_tile_128x72/
cargo fetch --locked --manifest-path prover/Cargo.toml
```

**Option indépendante · générer sa propre clé locale**
  ```bash
  pnpm hd:build                                                   # ≈ 30–50 s (Circom 2.2.3)
  curl -LO https://circom.info/powersOfTau28_hez_final_19.ptau    # 604 Mo (BLAKE2b-512 vérifié)
  PTAU=./powersOfTau28_hez_final_19.ptau pnpm hd:try:setup        # ≈ 4–5 min (clé locale dans build/, laisse fixtures/hd-vkey.json intact)
  cargo fetch --locked --manifest-path prover/Cargo.toml          # une fois pour la compilation hors ligne du prouveur natif
  ```
  `pnpm hd:try:setup` écrit la clé de vérification locale dans `build/zkcp_tile_128x72/vkey.json` afin de ne pas modifier `fixtures/hd-vkey.json` et de garder `pnpm hd:verify` valide. `pnpm hd:try` dérive automatiquement la clé de vérification depuis la `zkey` locale.

**Exemple de sortie attendue (`--fit quick`, 4 tuiles) :**

```text
[SIMULATION LOCALE] Aucun envoi réseau, aucune transaction Stellar.
Simulé     : clé agence, termes de vente (fixture) et révélation de clé en mémoire.
Photo      : 256×144 (4 tuile(s) 128×72, aperçu 32×18) · copie isolée préparée, original intact
Estimation : ≈ 12 s à 18 s (native) · ≈ 1,5 Go RAM (prouveur natif) + ≈ 0,5 à 1 Go (Node)
Sortie     : out/user-runs/2026-12-21T20-03-48-amara-original-851b (isolée, ignorée par git)
1/4 tuiles prouvées
...
4/4 tuiles prouvées

=== Résumé de l’essai local (simulation sans réseau) ===
Preuves    : 4 tuile(s) en 7.39 s (pic prouveur 1382 Mio)
Vérif.     : 0.23 s · 8/8 refus simulés conformes
Déchiffr.  : 0.26 s · RGB identique = true · autre clé refusée = true
Fichiers   : out/user-runs/.../preview-32x18.png, .../decrypted-256x144.png, .../offer.json, .../report.json
Sécurité   : original intact, sortie isolée hors git, aucun secret affiché.
```

**Formats, dimensions et temps indicatifs (prouveur natif, Apple Silicon 10 cœurs, ≈ 1,5 Go RAM prouveur) :**

| Dimensions (multiples de `128×72`) | Tuiles | Aperçu | Durée indicative (natif) |
|---|---|---|---|
| `128×72` | 1 | `16×9` | ≈ 4 à 7 s |
| `256×144` (`--fit quick`) | 4 | `32×18` | ≈ 10 à 18 s |
| `1280×720` (`--fit 720p`) | 100 | `160×90` | ≈ 4 à 6 min |
| `1920×1080` (`--fit 1080p`) | 225 | `240×135` | ≈ 9 à 14 min |

**Erreurs fréquentes :**
- *Format non supporté (JPEG, HEIC, WebP) ou PNG RGBA (canal alpha) / 16 bits / entrelacé* : le circuit prouve un PNG RGB 8 bits non entrelacé. Relancer avec `--fit quick` ou `--fit 1920x1080` (sur macOS via `sips`, repli automatique sur `ffmpeg` si `sips` est absent, ou conversion pure Node pour un PNG RGBA/gris déjà aux bonnes dimensions ; si ni `sips` ni `ffmpeg` n’est installé, la commande de conversion est indiquée dès `--check`).
- *Dimensions invalides* : largeur et hauteur doivent être des multiples exacts de `128×72` (plafond 3840×2160). Utiliser `--fit <W>x<H>`.
- *Circuit, `zkey` ou cache Cargo absent* : détectés dès `--check` avec les commandes exactes (`pnpm hd:build`, `PTAU=... pnpm hd:try:setup`, `cargo fetch --locked --manifest-path prover/Cargo.toml` ou `HD_PROVER=legacy`).
- *Dossier `--out` refusé* : choisir un dossier sous `out/` ou en dehors du dépôt git afin de ne jamais exposer de fichiers privés dans git.

### Maintenir la démo

`node scripts/hd-ttl.ts` lit les quatre expirations par RPC sans transaction. Le 21 décembre 2026 à 19 h 02 UTC, [une extension sur testnet](https://stellar.expert/explorer/testnet/tx/ad2db38ac6113cc016d86dc2bb9000cb79ad2cc42f18d861ef4f76f0832571f2) a porté les quatre échéances au ledger 7 071 224. Le RPC a confirmé 700 000 ledgers restants au ledger 6 371 224, soit environ 40 jours à 5 secondes par ledger. La cadence peut varier.

Contrôler avant chaque démo et prévoir une nouvelle extension si la marge avant la fin des évaluations tombe sous sept jours. Relever les nouvelles bornes et relancer `pnpm hd:verify`. Renouveler si nécessaire jusqu’à la fin du jury. Une lecture ne prolonge rien. En cas d’archivage, restaurer les entrées avant extension. Une réinitialisation du testnet impose un nouveau déploiement et de nouvelles preuves de vente.

## Historique · prototype 128 × 72

**Ce qui fonctionne (local puis Stellar testnet, 21 déc. 2026)** : Amara chiffre l’original 128×72 pour une seule agence, prouve en Groth16 que ce chiffré contient exactement l’original dont l’aperçu 2×2 a déjà été prouvé, et l’agence préfinance un séquestre Soroban qui vérifie cette preuve. Amara est payée en révélant un secret de libération. Ce secret devient public, mais seule la clé privée de l’agence permet de l’utiliser pour déchiffrer. Après paiement, l’agence récupère les 27 648 octets RGB exacts et reconstruit le fichier PNG d’origine à l’octet près (SHA-256 `4a581477…a15c`).

**Correctif d’expiration** : Amara verrouille d’abord la réclamation (`lock_claim`, signé, **sans secret**), ce qui gèle le remboursement pendant 720 ledgers. Elle ne révèle le secret qu’une fois ce verrou final, sans le faire simuler par un RPC. Une révélation retardée paie donc encore, au lieu de laisser l’agence déchiffrer et se faire rembourser.

**Testnet** : parcours complet sur une instance indépendante, [`CBEUD6Y4…3KC6`](https://stellar.expert/explorer/testnet/contract/CBEUD6Y4TLFGFX7ZW4LQG4YAT5C52CTKCJ3NKOYITUZCDYRS76EF3KC6) :
- le deal A est payé **après** son échéance grâce au verrou, avec un `claim` [inclus au ledger 6366527](https://stellar.expert/explorer/testnet/tx/bccc97f372d419b21f87251237031e538177bfc7bba711854d717b16d078ec16), et le PNG est reconstruit à l’octet près ;
- le deal B a expiré puis a été remboursé sans que son secret quitte jamais le processus ;
- 11 refus ont été observés par simulation et 1 refus est inclus sur la chaîne.

`pnpm testnet:verify` contrôle ces résultats sans aucune clé. Détails, frais et soldes : [RAPPORT.md](RAPPORT.md) §3 et §7.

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

Prérequis à installer : Node 24 (exécution directe des fichiers `.ts`), pnpm, `circom 2.2.3`, Rust avec `soroban-sdk 30.1.0` dans le cache cargo et `stellar-cli 30.1.0` (uniquement pour produire le `.wasm`).

```bash
cd prototype-c
pnpm install --frozen-lockfile    # bibliothèques publiées : snarkjs 0.7.6, circomlib 2.0.5, circomlibjs 0.1.7, @zk-kit/poseidon-cipher 0.3.2

# Vérifications rapides, sans artefact lourd (fixture publique versionnée)
pnpm typecheck
pnpm test                         # suite complète de tests node:test (petit circuit compilé à la volée, preuve réelle 128×72 versionnée)
cargo test --offline --manifest-path contract/Cargo.toml
pnpm testnet:verify               # sans clé, 4 s mesurées : relit le testnet (RPC, Horizon en secours) et vérifie les reçus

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
cargo test --offline --manifest-path contract-hd/Cargo.toml
pnpm hd:verify                    # sans clé : relit la vente HD testnet, revérifie les 225 preuves publiques
pnpm hd:run                       # 225 preuves fraîches en local, prouveur natif (prover/, build cargo hors ligne)
pnpm hd:testnet                   # nouvelle instance HD testnet : vente A, remboursement B, canari C
```

`pnpm testnet:verify` s’appuie sur `deployments/testnet.json`. Il vérifie notamment :
- le Wasm déployé est identique au build local, si ce build est présent ;
- chaque transaction a le statut et le ledger attendus ;
- les termes on-chain sont liés à la preuve, et la preuve Groth16 est valide ;
- les engagements sont égaux à `zk/public.json` ;
- `Poseidon(clé publiée) = keyLock` ;
- l’état final des deals est le bon et le solde du séquestre est nul ;
- quatre refus sont rejoués par simulation.

Ce script ne peut pas refaire le déchiffrement, car la clé privée de l’agence n’est pas publiée. Le testnet est réinitialisé périodiquement : les contrôles en ligne échoueront alors, mais les hashes et offres restent dans `deployments/`.

Le fichier `ptau` est celui de la cérémonie publique Hermez (pot19, `https://circom.info/powersOfTau28_hez_final_19.ptau`, 604 062 872 octets). Après un nouveau setup, il faut relancer `export-vk.ts` puis `pnpm e2e --write-fixture`, car la fixture est liée à la clé de vérification.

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
