# DiCoW v3.3 large native (`whisper.cpp` Metal) on Apple M2 (16 GB)

> **Statut : parité FP16 validée (0,00 pt sur `047a_EDRH`)** — mesures complètes Q8_0 et Q5_0 sur les 8 réunions en cours.

## Setup

- Machine : `runner-mac-01` (MacBook Air Apple M2, 16 Go, macOS 27.2.1 `26B131`).
- Prototype : `apps/bench/src/asr/dicow-native/` — patch sur `whisper.cpp` `v1.8.3` (commit `2eeeba56e9edd762b4b38467bab96c2517163158`), convertisseur GGML sans tête CTC (`82,8 M` paramètres retirés, 66 tenseurs FDDT conservés en F32), CLI `sondine-dicow-cli` avec saut des fenêtres silencieuses et DTW `WHISPER_AHEADS_LARGE_V3`, harnais séquentiel `speech diarize` (`speech.cpp` 0.9.3 + `Nemotron-3-Diarization-99M-Q8_0.gguf`, arrêt complet avant chargement de DiCoW) puis DiCoW natif.
- Modèle source : `BUT-FIT/DiCoW_v3_3_large` révision `e4198692189ff6058eaa1e7b63401911e0d78974` (CC-BY-4.0), converti en GGML (`f16` 2,9 GiB, `q8_0` 1,5 GiB, `q5_0` 1,0 GiB sur `/Volumes/T7`).
- Corpus : SUMM-RE test (CC-BY-SA-4.0, révision `47cb4ec3437ef5497b6092b8c6d1e0b5b1d86dc0`), scoring exact Sondine `fr-norm/1` + MeetEval `0.4.3` (`tcpWER` collar 5 s, `cpWER`, `WER`) et méthode des instants de mots du `2026-11-09`.

## 1. Parité FP16 sur `047a_EDRH` (seuil ±0,2 pt atteint : 0,00 pt)

Charge avant l'exécution (`native-f16-parity-v3`) : load `5.53 5.26 3.55`, mémoire disponible `7,82 Go`, swap `2,27 Go / 3,00 Go`, pressure `1`.
Charge après : load `1.72 2.89 2.97`, mémoire disponible `8,21 Go`, swap `2,27 Go / 3,00 Go`, pressure `1`.

| Variante (`047a_EDRH`, 18 min 15 s, 4 036 mots réf.) | tcpWER seg | tcpWER mot | cpWER | WER | Voix | RTFx total | Pic mémoire |
|---|---:|---:|---:|---:|---:|---:|---:|
| Référence PyTorch MPS FP16 (passe 1) | 10,51 % | 10,60 % | 10,36 % | 14,89 % | 3/3 | 2,12× | 7,03 Go |
| DiCoW natif `whisper.cpp` Metal FP16 (v2, avant alignement) | 11,15 % | 11,20 % | 10,90 % | 15,31 % | 3/3 | 2,67× | 3,94 Go |
| **DiCoW natif `whisper.cpp` Metal FP16 (v3, aligné)** | **10,51 %** | **10,65 %** | **10,33 %** | **15,06 %** | **3/3** | **3,24×** | **3,92 Go** |
| Écart v3 − MPS | **0,00 pt** | +0,05 pt | −0,03 pt | +0,17 pt | 0 | **+53 %** | **−44 %** |

- **Vérification numérique préalable (extrait de 60 s `clip60.pcm`) :**
  - Log-mel `whisper.cpp` vs HF `WhisperFeatureExtractor` : écart moyen **`1,42e-7`** (max `2,30e-5`) sur les frames `0..5995` et `mmax = 1,308104` identique à 6 décimales (seules les 5 dernières frames de fin de fichier diffèrent par padding zéro vs réflexion).
  - Metal GPU vs CPU : 14 segments strictement identiques (`exact_match=True`).
  - Natif FP16 v3 vs HF MPS FP16 sur `clip60.pcm` : **14 segments identiques mot pour mot** (y compris la casse et la ponctuation).
- **Instants des mots sur `047a_EDRH` (DTW `WHISPER_AHEADS_LARGE_V3`, 3 560 mots appariés) :** erreur médiane `90 ms`, p90 `240 ms`, p95 `360 ms`, `> 0,25 s` : `9,0 %`, `> 0,5 s` : `2,9 %`, `> 1 s` : `0,76 %`, `> 2 s` : `0,22 %`, `> 5 s` : `0,06 %`, `0 / 461` segments étalés (`segments/audio = 0,949×`).
- **Fenêtres silencieuses sautées :** `9 / 116`. Temps détaillés : diarisation `6,63 s` (`0,54 Go` pic), chargement modèle `3,63 s`, ASR `327,50 s` (`331,44 s` wall, `3,92 Go` footprint / `3,74 Go` RSS), total `338,06 s` (`3,24×` RTFx).

### Causes de l'écart initial (`+0,64 pt` en v2 → `0,00 pt` en v3) et correctifs

1. **`n_max_text_ctx` par défaut à `16384` (cause principale) :** dans `whisper.cpp`, `wparams.no_context = true` ne vide `prompt_past1` qu'avant la boucle `while (seek < seek_end)` et continue d'injecter les jetons de la fenêtre précédente (`<|startofprev|>`) dans les fenêtres suivantes tant que `n_max_text_ctx > 0`. Or DiCoW ne supporte pas le conditionnement inter-fenêtres (`condition_on_prev_tokens=False` dans `worker.py` et `NotImplementedError` dans `generation.py`). Corrigé par `wparams.n_max_text_ctx = 0`.
2. **Fallback de température/logprob/entropie absent de `worker.py` :** `temperature_inc = 0.2`, `logprob_thold = -1.0`, `entropy_thold = 2.4` déclenchaient de l'échantillonnage aléatoire sur certaines fenêtres peu denses. Aligné sur `worker.py` : pur greedy (`temperature = 0`, `temperature_inc = 0`, seuils désactivés).
3. **Plafond `n_max = 220` jetons par fenêtre dans `whisper.cpp` :** `whisper_n_text_ctx(ctx)/2 - 4 = 220` tronquait les fenêtres françaises denses (vs `448` dans HF). Porté à `whisper_n_text_ctx(ctx) - prompt.size() - 1` (`444`) pour les modèles FDDT.
4. **Activation GELU :** `whisper.cpp` utilise l'approximation tanh (`ggml_gelu`) alors que PyTorch utilise `erf` exact (`F.gelu`). Basculé vers `ggml_gelu_erf` (supporté nativement en Metal) pour les modèles FDDT.
5. **Découpe des segments, `<|0.00|>` et recul `seek_delta` :** prise en compte de `<|0.00|>` pour la monotonicité stricte des horodatages de fin, `t0` pris sur le jeton de début de segment (et non la fin du précédent), et recul de `seek_delta` vers l'horodatage de fermeture du dernier segment terminé lors d'une queue inachevée (identique à `_retrieve_segment` de `generation.py`).

## 2. Mesures sur les 8 réunions SUMM-RE (Q8_0 et Q5_0)

_En cours — banc détaché lancé après ce checkpoint._
