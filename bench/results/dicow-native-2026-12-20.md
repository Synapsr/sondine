# DiCoW v3.3 large native (`whisper.cpp` Metal) on Apple M2 (16 GB)

Prototype du portage natif de `BUT-FIT/DiCoW_v3_3_large` + `Nemotron-3-Diarization 99M Q8_0` dans `whisper.cpp` (Metal, sans Python, hors de l'app), avec vrais instants de mots par DTW (`WHISPER_AHEADS_LARGE_V3`) et saut des fenêtres silencieuses. L'objectif de cette passe est de valider la parité FP16 face à la référence PyTorch MPS (`dicow-mac-2026-12-20.md`) puis de mesurer `Q8_0` et `Q5_0` sur les 8 réunions SUMM-RE pour choisir la quantification des Mac de 8 et 16 Go.

## Setup

- Machine : `runner-mac-01` (MacBook Air Apple M2, GPU 10 cœurs, 16 Go RAM unifiée, macOS 27.2.1 `26B131`), applications de fond existantes laissées intactes.
- Prototype : `apps/bench/src/asr/dicow-native/` — patch `dicow-whisper-cpp.patch` sur `whisper.cpp` `v1.8.3` (commit `2eeeba56e9edd762b4b38467bab96c2517163158`), convertisseur `convert-dicow-to-ggml.py` sans tête CTC (`82,8 M` paramètres retirés, 66 tenseurs FDDT diagonaux conservés en F32), CLI `sondine-dicow-cli` (`dicow-cli.cpp`), et harnais séquentiel `run-bench.py`.
- Exécution séquentielle : pour chaque réunion, `speech diarize` (`speech.cpp` 0.9.3 `macos-arm64-metal` + `Nemotron-3-Diarization-99M-Q8_0.gguf`, 106 Mo) tourne puis quitte complètement avant le chargement de DiCoW (aucun recouvrement RAM, comme `light.ts`). Chaque binaire tourne sous `nice -n 19` et `/usr/bin/time -l`.
- Modèle source : `BUT-FIT/DiCoW_v3_3_large` révision `e4198692189ff6058eaa1e7b63401911e0d78974` (`CC-BY-4.0`), converti hors dépôt sur `/Volumes/T7` en :
  - `ggml-dicow-v3.3-large-f16.bin` (`2,9 GiB`, `3 095,71 Mo` chargés)
  - `ggml-dicow-v3.3-large-q8_0.bin` (`1,5 GiB`)
  - `ggml-dicow-v3.3-large-q5_0.bin` (`1,0 GiB`)
- Corpus : les 8 réunions SUMM-RE test (`linagora/SUMM-RE`, `CC-BY-SA-4.0`, révision `47cb4ec3437ef5497b6092b8c6d1e0b5b1d86dc0`), 2 h 38 min (`9 476,6 s`), `31 704` mots de référence, 3–4 voix.
- Scoring : exact Sondine `fr-norm/1` (`packages/core/src/text/fr-norm.ts` + apostrophes comme séparateurs) + MeetEval `0.4.3` (`tcpWER` collar 5 s sur segments et sur mots, `cpWER`, `WER`) et méthode des instants de mots du `2026-11-09`.

### Charge et mémoire hôte avant et après chaque étape

| Étape | Load (1 / 5 / 15 min) | RAM dispo (`vm_stat`) | Swap utilisé | Pressure |
| --- | --- | ---: | ---: | ---: |
| Avant parité FP16 v3 (`047a_EDRH`) | 5,53 / 5,26 / 3,55 | 7,82 Go | 2 268 Mo | 1 |
| Après parité FP16 v3 (`047a_EDRH`) | 1,72 / 2,89 / 2,97 | 8,21 Go | 2 268 Mo | 1 |
| Avant `Q8_0` (8 réunions) | 2,38 / 2,24 / 2,00 | 6,98 Go | 2 132 Mo | 1 |
| Après `Q8_0` (8 réunions) | 3,62 / 2,15 / 2,06 | 7,30 Go | 2 084 Mo | 1 |
| Avant `Q5_0` (8 réunions) | 3,49 / 2,15 / 2,06 | 7,61 Go | 2 084 Mo | 1 |
| Après `Q5_0` (8 réunions)\* | 28,93 / 16,96 / 12,27 | 8,43 Go | 2 874 Mo | 1 |

\* Une charge système externe a fortement augmenté sur le runner pendant les réunions `077c_EBPH` et `102a_EBRH` du passage `Q5_0` (load final `28,93`), ce qui ralentit le temps mur de ces deux réunions (`1,85×` et `1,84×`, contre `3,00×` pondéré sur les 6 autres réunions sous charge normale). La pression mémoire est restée à `1` (normale) pendant tout le banc.

## 1. Parité FP16 sur `047a_EDRH` (seuil ±0,2 pt validé : 0,00 pt)

| Variante (`047a_EDRH`, 18 min 15 s, 4 036 mots réf.) | tcpWER seg | tcpWER mot | cpWER | WER | Voix | RTFx total | Pic mémoire |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Référence PyTorch MPS FP16 (passe 1) | 10,51 % | 10,60 % | 10,36 % | 14,89 % | 3/3 | 2,12× | 7,03 Go |
| DiCoW natif `whisper.cpp` Metal FP16 (v2, avant alignement) | 11,15 % | 11,20 % | 10,90 % | 15,31 % | 3/3 | 2,67× | 3,94 Go |
| **DiCoW natif `whisper.cpp` Metal FP16 (v3, aligné)** | **10,51 %** | **10,65 %** | **10,33 %** | **15,06 %** | **3/3** | **3,24×** | **3,92 Go** |
| Écart natif FP16 v3 − MPS FP16 | **0,00 pt** | +0,05 pt | −0,03 pt | +0,17 pt | 0 | **+53 %** | **−44 %** |
| _Pour mémoire : natif `Q8_0` sur `047a_EDRH`_ | _10,43 %_ | _10,58 %_ | _10,26 %_ | _14,99 %_ | _3/3_ | _3,17×_ | _2,39 Go_ |
| _Pour mémoire : natif `Q5_0` sur `047a_EDRH`_ | _10,38 %_ | _10,53 %_ | _10,21 %_ | _15,09 %_ | _3/3_ | _3,01×_ | _1,85 Go_ |

- **Vérifications numériques sur extrait 60 s (`clip60.pcm`) :**
  - Log-mel `whisper.cpp` vs `WhisperFeatureExtractor` (HF) : écart moyen **`1,42e-7`** (max `2,30e-5`) sur les frames `0..5995`, `mmax = 1,308104` identique à 6 décimales (seules les 5 dernières frames de fin de fichier diffèrent par padding zéro vs réflexion).
  - Metal GPU vs CPU : 14 segments strictement identiques (`exact_match=True`).
  - Natif FP16 v3 vs HF MPS FP16 : **14 segments identiques mot pour mot** (y compris casse et ponctuation).
- **Temps et fenêtres sur `047a_EDRH` FP16 v3 :** diarisation `6,63 s` (`0,54 Go` pic), chargement modèle `3,63 s`, ASR `327,50 s` (`331,44 s` wall, `3,92 Go` footprint / `3,74 Go` max RSS), total `338,06 s` (`3,24×` RTFx), `9 / 116` fenêtres silencieuses sautées.

### Causes de l'écart initial (`+0,64 pt` en v2 → `0,00 pt` en v3)

1. **`n_max_text_ctx` par défaut à `16384` (cause majeure) :** dans `whisper.cpp`, `wparams.no_context = true` ne vide `prompt_past1` qu'avant la boucle `while (seek < seek_end)` et continue d'injecter les jetons de la fenêtre précédente (`<|startofprev|>`) tant que `n_max_text_ctx > 0`. Or DiCoW interdit le conditionnement inter-fenêtres (`condition_on_prev_tokens=False` dans `worker.py`, `NotImplementedError` dans `generation.py`). Corrigé par `wparams.n_max_text_ctx = 0`.
2. **Fallback température/logprob/entropie absent de `worker.py` :** `temperature_inc = 0.2`, `logprob_thold = -1.0`, `entropy_thold = 2.4` basculaient vers de l'échantillonnage aléatoire. Aligné sur `worker.py` : pur greedy (`temperature = 0`, `temperature_inc = 0`, seuils désactivés).
3. **Plafond `n_max = 220` jetons par fenêtre dans `whisper.cpp` :** `whisper_n_text_ctx(ctx)/2 - 4 = 220` tronquait les fenêtres françaises denses (vs `448` dans HF). Porté à `whisper_n_text_ctx(ctx) - prompt.size() - 1` (`444`) pour les modèles FDDT.
4. **GELU exact :** bascule de `ggml_gelu` (approximation tanh) vers `ggml_gelu_erf` (identique à `torch.nn.functional.gelu`, supporté nativement en Metal).
5. **Découpe des segments, `<|0.00|>` et recul `seek_delta` :** prise en compte de `<|0.00|>` dans la monotonicité stricte des horodatages de fin, `t0` lu sur le jeton de début du segment suivant (et non `t1` du segment précédent), et recul de `seek_delta` sur l'horodatage de fermeture du dernier segment terminé en cas de queue inachevée (`_retrieve_segment` de `generation.py`).

## 2. Mesures sur les 8 réunions SUMM-RE (`Q8_0` et `Q5_0`)

### Comparaison globale face aux références

| Moteur | Corpus | Poids | tcpWER seg | tcpWER mot | cpWER | WER | Voix | RTFx | Pic mémoire |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Nemotron 3.5 Transcribe 30B IQ4_NL (M5 réf.) | 8 SUMM-RE | ~17 Go | 17,90 % | 17,9 % | 17,60 % | 26,50 % | 8/8 | 2,7× (M5) | 19,0 Go |
| DiCoW v3.3 large + Nemotron-3-Diar 99M (RTX 5080 BF16) | 8 SUMM-RE | 3,1 Go | 18,33 % | – | 18,11 % | 22,04 % | 8/8 | 27,6× (5080) | 3,93 Go VRAM |
| DiCoW v3.3 large + Nemotron-3-Diar 99M (M2 PyTorch MPS FP16) | 4 SUMM-RE | 6,1 Go | 17,78 % | 17,79 % | 17,54 % | 21,68 % | 4/4 | 1,94× (M2) | 8,64 Go |
| DiCoW natif `whisper.cpp` Metal **FP16** (parité) | 1 SUMM-RE (`047a`) | 2,9 GiB | 10,51 % | 10,65 % | 10,33 % | 15,06 % | 1/1 | 3,24× (M2) | 3,92 Go |
| **DiCoW natif `whisper.cpp` Metal `Q8_0`** | **8 SUMM-RE** | **1,5 GiB** | **18,46 %** | **18,54 %** | **18,26 %** | **22,19 %** | **8/8** | **3,15× (M2)** | **2,53 Go** (`2,42` RSS) |
| **DiCoW natif `whisper.cpp` Metal `Q5_0`** | **8 SUMM-RE** | **1,0 GiB** | **19,46 %** | **19,52 %** | **19,26 %** | **23,23 %** | **8/8** | **2,59× (M2)\*** | **1,93 Go** (`1,92` RSS) |
| Qwen3-ASR 1.7B + Sortformer (léger actuel, ce M2 sous charge) | 8 SUMM-RE | ~1,3 Go | 30,20 % | – | 29,60 % | 28,30 % | 8/8 | 4,5× (`4,3×` w/ diar) | 2,34 Go |

\* Sur les 6 réunions exécutées avant le pic de charge externe (`load 28,9`), `Q5_0` tourne à **`3,00×` RTFx** (contre `3,35×` pour `Q8_0` sur ces 6 mêmes réunions, soit ~10 % de surcoût de dépaquetage 5 bits sur Metal).

### Détail par réunion (`Q8_0` et `Q5_0` vs RTX 5080 BF16 et MPS FP16)

| Réunion (mots réf.) | Voix | tcpWER (5080 / MPS) | **Q8_0 tcpWER** | **Q8_0 cpWER** | Q8_0 RTFx / pic | **Q5_0 tcpWER** | **Q5_0 cpWER** | Q5_0 RTFx / pic | Fen. sautées (Q8) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `007a_ECRH` (5 923) | 4/4 | 19,0 / 19,08 % | 18,76 % | 18,59 % | 2,80× / 2,44 Go | 18,79 % | 18,61 % | 2,43× / 1,90 Go | 25 / 171 |
| `012c_EBPZ` (3 108) | 3/3 | 18,6 / – % | 18,82 % | 18,66 % | 3,87× / 2,39 Go | 19,02 % | 18,89 % | 3,36× / 1,84 Go | 12 / 123 |
| `013c_EAPD` (3 920) | 4/4 | 23,0† / – % | 15,87 % | 15,71 % | 3,10× / 2,41 Go | 22,93 %† | 22,78 % | 2,82× / 1,93 Go | 31 / 173 |
| `024c_EBPH` (3 664) | 3/3 | 11,0 / – % | 10,70 % | 10,67 % | 3,47× / 2,40 Go | 11,00 % | 10,97 % | 3,23× / 1,86 Go | 7 / 129 |
| `047a_EDRH` (4 036) | 3/3 | 10,7 / 10,51 % | 10,43 % | 10,26 % | 3,17× / 2,39 Go | 10,38 % | 10,21 % | 3,01× / 1,85 Go | 9 / 116 |
| `077c_EBPH` (3 585) | 4/4 | 22,8 / – % | 22,26 % | 22,01 % | 2,98× / 2,41 Go | 23,01 % | 22,76 % | 1,85×\* / 1,87 Go | 36 / 168 |
| `093c_EBPZ` (2 639) | 3/3 | 17,8 / 18,08 % | 17,92 % | 17,66 % | 4,13× / 2,39 Go | 18,26 % | 17,96 % | 3,49× / 1,85 Go | 35 / 118 |
| `102a_EBRH` (4 829) | 4/4 | 22,5 / 22,12 % | 30,01 %† | 29,63 % | 2,43× / 2,53 Go | 29,76 %† | 29,38 % | 1,84×\* / 1,87 Go | 21 / 170 |
| **Total 8 réunions (31 704)** | **8/8** | **18,33 %** (5080) | **18,46 %** | **18,26 %** | **3,15× / 2,53 Go** | **19,46 %** | **19,26 %** | **2,59×\* / 1,93 Go** | **176 / 1 168 (15,1 %)** |
| _Sous-ensemble 6 réunions sans boucle (22 955 mots)_ | _6/6_ | _–_ | _16,47 %_ | _16,30 %_ | _3,33×_ | _16,70 %_ | _16,52 %_ | _2,74×_ | _–_ |
| _Sous-ensemble 4 réunions MPS (17 427 mots)_ | _4/4_ | _17,87 / 17,78 %_ | _19,82 %†_ | _19,58 %_ | _3,00×_ | _19,80 %†_ | _19,55 %_ | _2,52×_ | _–_ |

- **Temps mur totaux (2 h 38 min = `9 476,6 s` audio) :**
  - `Q8_0` : `3 007,1 s` (`50 min 07 s`) = `57,9 s` diarisation (`163,6×`, pic `0,58 Go`) + `2 949,2 s` DiCoW (`3,21×` ASR seul, dont `16,4 s` de chargement sur 8 runs, pic `2,53 Go` footprint / `2,42 Go` max RSS).
  - `Q5_0` : `3 660,2 s` (`61 min 00 s`, sous pic de charge en fin de run) = `66,7 s` diarisation (`142,1×`, pic `0,58 Go`) + `3 593,5 s` DiCoW (`2,64×` ASR seul, dont `11,1 s` de chargement, pic `1,93 Go` footprint / `1,92 Go` max RSS).
- **† Diagnostic des boucles de répétition en greedy pur :**
  - L'alignement strict sur `worker.py` (`temperature_inc = 0`, aucun garde-fou anti-répétition) expose rarement une fenêtre de 30 s à une boucle Whisper jusqu'à `n_max = 444` jetons :
    - en **`Q8_0`** : **1 seule fenêtre sur 1 168** (`102a_EBRH`, S1 `[985,86–1015,86]`, 384× `"je"`), responsable à elle seule de `+7,5 pts` sur `102a_EBRH` (`30,01 %` vs `22,5 %`) et de `+1,2 pt` sur l'agrégat 8 réunions ; à l'inverse, `013c_EAPD` ne boucle pas (`15,87 %` vs `23,0 %` sur RTX 5080 BF16 qui bouclait).
    - en **`Q5_0`** : **2 fenêtres sur 1 171** (`102a_EBRH` S1 361× `"je"` + `013c_EAPD` S3 `[440,78–470,78]` 257× `"on"`), expliquant l'essentiel du `+1,00 pt` d'écart entre `Q5_0` et `Q8_0`.
  - Hors ces deux réunions à boucle (`6` réunions, `22 955` mots de réf.), la perte intrinsèque de `Q5_0` par rapport à `Q8_0` n'est que de **`+0,23 pt`** (`16,70 %` vs `16,47 %` `tcpWER`), et sur `047a_EDRH` `Q8_0` (`10,43 %`) et `Q5_0` (`10,38 %`) sont au niveau du FP16 (`10,51 %`).
  - **Action pour la passe d'intégration :** ajouter un garde-fou ciblé (coupure ou retry `T = 0,2` uniquement si une fenêtre atteint `n_max` sans `<|eot|>` ou répète un n-gramme ≥ 8× consécutives, sans toucher aux fenêtres normales).

## 3. Instants des mots (méthode du `2026-11-09`)

| Variante | Corpus (mots appariés) | tcpWER seg | tcpWER mot | Médiane | p90 | p95 | > 0,25 s | > 0,5 s | > 1 s | > 2 s | > 5 s | Segments étalés |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `worker.py` `synthesize_tokens` (passe 1) | 4 SUMM-RE (14 380) | 17,78 % | 17,79 % | 139 ms | 502 ms | 671 ms | 29,8 % | 10,0 % | 1,66 % | 0,18 % | 0,02 % | 0 / 2 127 |
| PyTorch MPS `dtw_large_v3` (passe 1) | 4 SUMM-RE (14 380) | 17,78 % | 17,79 % | 64 ms | 196 ms | 335 ms | 7,3 % | 2,8 % | 0,79 % | 0,17 % | 0,02 % | 0 / 2 127 |
| Natif `whisper.cpp` FP16 DTW | `047a_EDRH` (3 560) | 10,51 % | 10,65 % | 90 ms | 240 ms | 360 ms | 9,0 % | 2,9 % | 0,76 % | 0,22 % | 0,06 % | 0 / 461 |
| **Natif `whisper.cpp` `Q8_0` DTW** | **8 SUMM-RE (26 201)** | **18,46 %** | **18,54 %** | **80 ms** | **230 ms** | **360 ms** | **8,6 %** | **3,0 %** | **0,82 %** | **0,25 %** | **0,04 %** | **0 / 4 146** |
| **Natif `whisper.cpp` `Q5_0` DTW** | **8 SUMM-RE (26 136)** | **19,46 %** | **19,52 %** | **80 ms** | **230 ms** | **360 ms** | **8,6 %** | **3,0 %** | **0,78 %** | **0,22 %** | **0,03 %** | **0 / 4 150** |
| _Réf. : Nemotron 30B réparé (`11-09`)_ | _8 SUMM-RE_ | _17,9 %_ | _17,9 %_ | _50 ms_ | _–_ | _–_ | _–_ | _–_ | _–_ | _0,16 %_ | _0,02 %_ | _3 / 5 620_ |

- La quantification (`FP16 → Q8_0 → Q5_0`) ne dégrade **aucunement** la précision temporelle DTW : médiane **80 ms**, p90 **230 ms**, `> 0,25 s` **8,6 %** (divisé par 3,5× vs `synthesize_tokens`), `> 2 s` **0,22–0,25 %**, `> 5 s` **0,03–0,04 %**, **0 segment étalé sur 4 146 / 4 150**.
- Le biais médian positif de `+71 ms` (`whisper.cpp` DTW aligne la fin acoustique du jeton BPE alors que `word-times` mesure le milieu du mot) explique l'écart résiduel de `16 ms` entre `80 ms` (`whisper.cpp`) et `64 ms` (DTW PyTorch passe 1) ; un décalage constant ou une prise de milieu `(t_prev + t_cur)/2` le réduira encore si souhaité en passe 3.

## 4. Recommandation pour les Mac de 8 et 16 Go

- **Mac de 16 Go → `Q8_0` (`ggml-dicow-v3.3-large-q8_0.bin`, `1,5 GiB`) :**
  - **`18,46 %` tcpWER** (`+0,13 pt` vs RTX 5080 BF16, **`−11,74 pts`** vs le palier léger actuel `Qwen3-ASR 1.7B` à `30,20 %`, et à `+0,56 pt` de Nemotron 30B qui consomme 19 Go), **`8/8` voix**, **`3,15×` RTFx** sur M2 (1,62× plus rapide que PyTorch MPS), et seulement **`2,53 Go` de pic mémoire** (identique au `2,34 Go` de `Qwen3-ASR 1.7B`).
- **Mac de 8 Go → `Q5_0` (`ggml-dicow-v3.3-large-q5_0.bin`, `1,0 GiB`) :**
  - **Pic mémoire sous la barre des 2 Go (`1,93 Go` max sur les 8 réunions**, `1,84–1,93 Go`, soit `−0,60 Go` sous `Q8_0` et `−0,41 Go` sous `Qwen3-ASR 1.7B`), ce qui laisse ~6 Go à macOS + Electron + navigateur.
  - Coût qualité intrinsèque mesuré à **`+0,23 pt`** hors boucle greedy (`19,46 %` brut avec 2 boucles greedy, toujours **`−10,74 pts`** devant `Qwen3-ASR 1.7B`), vitesse ~`3,0×` RTFx sous charge normale (`2,59×` avec pic de charge), instants des mots identiques à `Q8_0` (`80 ms` médiane).

## 5. Ce qui reste pour l'intégration dans l'app (passe 3)

1. **Garde-fou anti-boucle greedy ciblé** dans le décodeur DiCoW (détection de répétition n-gramme ou dépassement `n_max` sans `<|eot|>` → retry ciblé à `T = 0,2` uniquement sur la fenêtre fautive, sans toucher aux fenêtres saines).
2. **Protocole 3 JSON-lines + helper signé :** empaqueter le worker DiCoW sur le modèle de `Sondine Transcribe.app` (protocole `speech.cpp` 3, progression par fenêtre/locuteur, annulation propre, arrêt séquentiel de `speech diarize` avant chargement DiCoW).
3. **Catalogue, téléchargement et ADR :** hébergement/SHA-256 des poids GGML `Q8_0` (`1,5 GiB`) et `Q5_0` (`1,0 GiB`), sélection automatique 8 Go (`Q5_0`) / 16 Go (`Q8_0`) dans `@sondine/engines` (remplacement ou ajout au palier léger ADR 062), et nouvel ADR dédiant le portage natif.
4. **Optimisations optionnelles ultérieures (non bloquantes) :** réduction du buffer temporaire `compute buffer (decode)` (`602 Mo` quand DTW est actif) pour gagner encore `~0,3–0,4 Go` sur Mac 8 Go, et batching du décodeur multi-locuteurs ou encodeur Core ML ANE si un gain de vitesse au-delà de `3,15×` est recherché.

## Non mesuré dans cette passe

- **FP16 complet sur les 8 réunions :** seul `047a_EDRH` a été mesuré en FP16 natif (parité `0,00 pt` confirmée, `3,24×`, `3,92 Go`) ; les 8 réunions complètes ont été mesurées en `Q8_0` et `Q5_0`.
- **Quantifications `Q5_K` / `Q4_K` / `Q6_K`, batching décodeur multi-voix et encodeur Core ML ANE :** hors périmètre de la passe 2.
- **Autres langues que le français et audio champ lointain mono-micro réel :** corpus limité aux 8 réunions SUMM-RE (français, micros proches sommés).
- **Exécution réelle sur un Mac physique de 8 Go :** la tenue sur 8 Go est déduite du pic mesuré de `1,89–1,93 Go` en `Q5_0` (diarisation `0,58 Go` terminée avant chargement) sur ce M2 de 16 Go.

## 6. Garde-fou anti-boucle et variante DTW « milieu du jeton » (`5365fe5`)

### Implémentation du garde-fou (`dicow-whisper-cpp.patch` + `dicow-cli.cpp`)

- **Déclenchement strict** par fenêtre de 30 s, uniquement dans deux cas :
  1. la fenêtre atteint `n_max` (`444` jetons) sans `<|endoftext|>` (`hit_nmax`) ;
  2. le taux de compression `gzip` (zlib niveau 9, framing gzip identique au critère de Whisper) du texte de la fenêtre dépasse `2,4` (`gzip>2.4`).
  Les seuils `logprob_thold` et `entropy_thold` par défaut de `whisper.cpp` restent désactivés : toute fenêtre qui ne déclenche rien rend la sortie greedy `T = 0` strictement inchangée.
- **Résolution :** relance uniquement le décodeur (l'encodeur n'est pas recalculé) à `T = 0,2`, puis `0,4`, `0,6`, `0,8`, `1,0` jusqu'à obtenir une sortie sans `hit_nmax` et avec `gzip <= 2,4`. Si aucune température ne passe à `T = 1,0`, le garde-fou reprend la séquence greedy de `T = 0`, coupe la boucle n-gramme répétée en conservant la première occurrence, et ferme proprement le segment.
- **Journal :** chaque déclenchement est journalisé (`meeting`, `speaker`, fenêtre `[start–end]`, raison, `gzip_ratio`, issue, `retries`) sur stderr et dans `loop_guard_events`.

### Charge et mémoire hôte (banc avec garde-fou)

| Étape | Load (1 / 5 / 15 min) | RAM dispo (`vm_stat`) | Swap utilisé | Pressure |
| --- | --- | ---: | ---: | ---: |
| Avant parité FP16 (`047a_EDRH`) | 2,77 / 5,26 / 7,04 | 8,20 Go | 3 007 Mo | 1 |
| Après parité FP16 (`047a_EDRH`) | 2,02 / 2,98 / 5,34 | 9,32 Go | 2 975 Mo | 1 |
| Avant `Q8_0` + garde-fou (8 réunions) | 2,51 / 2,92 / 5,14 | 9,00 Go | 2 967 Mo | 1 |
| Après `Q8_0` + garde-fou (8 réunions)\* | 9,65 / 9,34 / 9,39 | 7,99 Go | 4 883 Mo | 1 |
| Avant `Q5_0` + garde-fou (8 réunions)\* | 15,99 / 10,90 / 9,95 | 3,55 Go | 4 827 Mo | 1 |
| Après `Q5_0` + garde-fou (8 réunions)\* | 9,92 / 5,13 / 5,94 | 4,58 Go | 4 377 Mo | 1 |

\* Une charge système externe soutenue sur le runner (`load 9,6–16,0`) a ralenti le temps mur de ce passage par rapport au passage sans garde-fou (`Q8_0` : `2,56×` sous charge vs `3,15×` au calme, le garde-fou lui-même ne relançant que 2 fenêtres sur 1 167, soit < 2 s de calcul).

### Résultats sur les 8 réunions SUMM-RE (avec garde-fou)

| Moteur (8 réunions, 31 704 mots réf.) | Poids | tcpWER seg | tcpWER mot (milieu) | cpWER | WER | Voix | RTFx (M2) | Pic mémoire | Déclenchements / boucles restantes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Nemotron 3.5 Transcribe 30B IQ4_NL (M5 réf.) | ~17 Go | 17,90 % | 17,9 % | 17,60 % | 26,50 % | 8/8 | 2,7× (M5) | 19,0 Go | – |
| DiCoW v3.3 large + Nemotron-3-Diar 99M (RTX 5080 BF16) | 3,1 Go | 18,33 % | – | 18,11 % | 22,04 % | 8/8 | 27,6× (5080) | 3,93 Go VRAM | – |
| DiCoW natif `Q8_0` sans garde-fou (§2) | 1,5 GiB | 18,46 % | 18,54 % | 18,26 % | 22,19 % | 8/8 | 3,15× | 2,53 Go | 0 / 1 |
| **DiCoW natif `Q8_0` + garde-fou** | **1,5 GiB** | **17,29 %** | **17,37 %** | **17,10 %** | **20,99 %** | **8/8** | **2,56×\*** | **2,44 Go** (`2,43` RSS) | **2 / 0** |
| DiCoW natif `Q5_0` sans garde-fou (§2) | 1,0 GiB | 19,46 % | 19,52 % | 19,26 % | 23,23 % | 8/8 | 2,59× | 1,93 Go | 0 / 2 |
| **DiCoW natif `Q5_0` + garde-fou** | **1,0 GiB** | **17,55 %** | **17,62 %** | **17,35 %** | **21,27 %** | **8/8** | **2,61×\*** | **1,89 Go** (`1,91` RSS) | **2 / 0** |
| Qwen3-ASR 1.7B + Sortformer (léger actuel, ce M2) | ~1,3 Go | 30,20 % | – | 29,60 % | 28,30 % | 8/8 | 4,5× (`4,3×` w/ diar) | 2,34 Go | – |

### Détail par réunion (`Q8_0` et `Q5_0` avec garde-fou)

| Réunion (mots réf.) | Voix | Q8_0 tcpWER (avant → après) | Q8_0 cpWER | Q8_0 décl. / pic | Q5_0 tcpWER (avant → après) | Q5_0 cpWER | Q5_0 décl. / pic |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `007a_ECRH` (5 923) | 4/4 | 18,76 → **18,76 %** (`0,00`) | 18,59 % | 0 / 2,44 Go | 18,79 → **18,79 %** (`0,00`) | 18,61 % | 0 / 1,86 Go |
| `012c_EBPZ` (3 108) | 3/3 | 18,82 → **18,92 %** (`+0,10`) | 18,76 % | 1 / 2,39 Go | 19,02 → **19,02 %** (`0,00`) | 18,89 % | 0 / 1,84 Go |
| `013c_EAPD` (3 920) | 4/4 | 15,87 → **15,87 %** (`0,00`) | 15,71 % | 0 / 2,41 Go | 22,93 → **16,43 %** (`−6,50`) | 16,25 % | 1 / 1,87 Go |
| `024c_EBPH` (3 664) | 3/3 | 10,70 → **10,70 %** (`0,00`) | 10,67 % | 0 / 2,39 Go | 11,00 → **11,00 %** (`0,00`) | 10,97 % | 0 / 1,84 Go |
| `047a_EDRH` (4 036) | 3/3 | 10,43 → **10,43 %** (`0,00`) | 10,26 % | 0 / 2,39 Go | 10,38 → **10,38 %** (`0,00`) | 10,21 % | 0 / 1,79 Go |
| `077c_EBPH` (3 585) | 4/4 | 22,26 → **22,26 %** (`0,00`) | 22,01 % | 0 / 2,41 Go | 23,01 → **23,01 %** (`0,00`) | 22,76 % | 0 / 1,87 Go |
| `093c_EBPZ` (2 639) | 3/3 | 17,92 → **17,92 %** (`0,00`) | 17,66 % | 0 / 2,39 Go | 18,26 → **18,26 %** (`0,00`) | 17,96 % | 0 / 1,85 Go |
| `102a_EBRH` (4 829) | 4/4 | 30,01 → **22,32 %** (`−7,69`) | 21,95 % | 1 / 2,42 Go | 29,76 → **22,53 %** (`−7,23`) | 22,16 % | 1 / 1,89 Go |
| **Total 8 réunions (31 704)** | **8/8** | **18,46 → 17,29 %** (`−1,17`) | **17,10 %** | **2 / 2,44 Go** | **19,46 → 17,55 %** (`−1,91`) | **17,35 %** | **2 / 1,89 Go** |

### Journal complet des déclenchements et preuve d'identité hors déclenchement

| Run | Réunion | Voix | Fenêtre | Raison | Ratio gzip | Issue | Vraie boucle ? |
| --- | --- | --- | --- | --- | ---: | --- | --- |
| `Q8_0` | `012c_EBPZ` | S0 | `[814,84–844,84 s]` | `n_max+gzip>2.4` | 13,51 | `retry_ok` à `T = 0,2` (1 retry) | Oui (boucle tronquée silencieusement auparavant) |
| `Q8_0` | `102a_EBRH` | S1 | `[972,62–1002,62 s]` | `n_max+gzip>2.4` | 10,99 | `retry_ok` à `T = 0,4` (2 retries) | Oui (384× `"je"` sans garde-fou) |
| `Q5_0` | `013c_EAPD` | S3 | `[440,78–470,78 s]` | `gzip>2.4` | 25,67 | `retry_ok` à `T = 0,4` (2 retries) | Oui (257× `"on"` sans garde-fou ; n'atteignait pas `n_max`) |
| `Q5_0` | `102a_EBRH` | S1 | `[972,62–1002,62 s]` | `n_max+gzip>2.4` | 11,00 | `retry_ok` à `T = 0,4` (2 retries) | Oui (361× `"je"` sans garde-fou) |

- **Bilan des déclenchements :** **4 déclenchements sur 2 338 fenêtres cumulées** (`2 / 1 167` en `Q8_0`, `2 / 1 171` en `Q5_0`, soit `0,17 %`), **4 vraies boucles (0 faux positif)**, toutes résolues par retry à `T = 0,2` ou `0,4` (aucune coupure de secours nécessaire, `0` boucle restante détectée sur les 16 transcriptions).
- **Preuve que les fenêtres sans déclenchement sont identiques :**
  - Sur `047a_EDRH` en FP16 : `0` déclenchement, sortie identique au chiffre près (`10,51 %` tcpWER, `10,33 %` cpWER, `15,06 %` WER, `3 560` mots appariés, `3,24×` RTFx, `3,92 Go` pic).
  - Sur les **6 réunions sans déclenchement de `Q8_0`** (`007a`, `013c`, `024c`, `047a`, `077c`, `093c`) et les **6 réunions sans déclenchement de `Q5_0`** (`007a`, `012c`, `024c`, `047a`, `077c`, `093c`) : `0,00 pt` d'écart sur `tcpWER`, `cpWER`, `WER`, `del_pct`, nombre exact de `matched_words` et médiane des temps de mots identiques au passage sans garde-fou.

### Instants des mots : standard vs variante « milieu du jeton » (sans relancer le décodage)

Dans `whisper.cpp`, l'ancre DTW `t_dtw[k]` correspond au centre acoustique du jeton BPE `k` : prendre `[t_dtw[k], t_dtw[k+1]]` décale chaque mot de `+71 ms`, et prendre `[t_dtw[k-1], t_dtw[k]]` le décale de `−95 ms`. Placer les frontières entre jetons au milieu `[(t_prev + t_cur)/2, (t_cur + t_next)/2]` (calculé sur le même passage DTW, sans relancer le décodage) annule le biais et divise l'erreur médiane par **2,7×** :

| Variante (8 réunions SUMM-RE, sauf FP16 = `047a`) | Mots appariés | tcpWER mot | Médiane | Biais médian | p90 | p95 | > 0,25 s | > 0,5 s | > 1 s | > 2 s | > 5 s | Segments étalés |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `Q8_0` DTW standard `[t_cur, t_next]` | 26 228 | 17,38 % | 80 ms | +71 ms | 230 ms | 360 ms | 8,6 % | 3,0 % | 0,79 % | 0,23 % | 0,04 % | 0 / 4 148 |
| **`Q8_0` DTW milieu `[(t_prev+t_cur)/2, (t_cur+t_next)/2]`** | **26 228** | **17,37 %** | **30 ms** | **−3 ms** | **185 ms** | **321 ms** | **6,9 %** | **2,6 %** | **0,77 %** | **0,23 %** | **0,04 %** | **0 / 4 148** |
| `Q5_0` DTW standard `[t_cur, t_next]` | 26 170 | 17,62 % | 80 ms | +71 ms | 230 ms | 358 ms | 8,6 % | 2,9 % | 0,76 % | 0,20 % | 0,03 % | 0 / 4 151 |
| **`Q5_0` DTW milieu `[(t_prev+t_cur)/2, (t_cur+t_next)/2]`** | **26 170** | **17,62 %** | **30 ms** | **−4 ms** | **184 ms** | **318 ms** | **6,8 %** | **2,5 %** | **0,75 %** | **0,20 %** | **0,03 %** | **0 / 4 151** |
| _Réf. : FP16 DTW milieu (`047a_EDRH`)_ | _3 560_ | _–_ | _30 ms_ | _−5 ms_ | _188 ms_ | _–_ | _7,1 %_ | _–_ | _–_ | _0,17 %_ | _–_ | _0 / 461_ |
| _Réf. : Nemotron 30B réparé (`2026-11-09`)_ | _–_ | _17,9 %_ | _50 ms_ | _–_ | _–_ | _–_ | _–_ | _–_ | _–_ | _0,16 %_ | _0,02 %_ | _3 / 5 620_ |

### Conclusion mise à jour pour la proposition d'intégration

Avec le garde-fou anti-boucle et la variante DTW milieu du jeton :
- **Mac 16 Go (`Q8_0`, `1,5 GiB`, pic `2,44 Go`) :** **`17,29 %` tcpWER** (`17,10 %` cpWER, `8/8` voix) — **meilleur que Nemotron 30B (`17,90 %`, 19 Go) de `−0,61 pt`** à 7,8× moins de mémoire, et **`−12,91 pts`** devant `Qwen3-ASR 1.7B` à mémoire équivalente, avec **`30 ms`** d'erreur médiane sur les mots.
- **Mac 8 Go (`Q5_0`, `1,0 GiB`, pic `1,89 Go`) :** **`17,55 %` tcpWER** (`17,35 %` cpWER, `8/8` voix) — **lui aussi meilleur que Nemotron 30B (`−0,35 pt`)** et à seulement **`+0,26 pt`** de `Q8_0`, tout en restant sous `1,9 Go` de pic mémoire et à **`30 ms`** d'erreur médiane sur les mots.
