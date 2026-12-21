# DiCoW v3.3 large native (`whisper.cpp` Metal) on Apple M2 (16 GB)

> **Statut : parité en cours** (checkpoint intermédiaire avant la passe d'investigation de l'écart FP16 et les mesures Q8_0 / Q5_0 sur les 8 réunions).

## Setup

- Machine : `runner-mac-01` (MacBook Air Apple M2, 16 Go, macOS 27.2.1).
- Prototype : `apps/bench/src/asr/dicow-native/` — patch sur `whisper.cpp` `v1.8.3` (commit `2eeeba56e9edd762b4b38467bab96c2517163158`), convertisseur GGML sans tête CTC, CLI `sondine-dicow-cli` avec saut des fenêtres silencieuses et DTW `WHISPER_AHEADS_LARGE_V3`, harnais séquentiel `speech diarize` (0.9.3 + `Nemotron-3-Diarization-99M-Q8_0.gguf`) puis DiCoW natif.
- Modèle source : `BUT-FIT/DiCoW_v3_3_large` révision `e4198692189ff6058eaa1e7b63401911e0d78974` (CC-BY-4.0), converti en `ggml-dicow-v3.3-large-f16.bin` (2,9 GiB).
- Corpus : SUMM-RE test (CC-BY-SA-4.0, révision `47cb4ec3437ef5497b6092b8c6d1e0b5b1d86dc0`), scoring `fr-norm/1` + MeetEval `0.4.3` (collar 5 s) et méthode des instants de mots du `2026-11-09`.

## Parité FP16 sur `047a_EDRH` (en cours)

Charge avant l'exécution (`native-f16-parity-v2`) : load `1.78 1.90 2.48`, mémoire disponible `9,49 Go`, swap `3,18 Go / 4,00 Go`.

| Variante (`047a_EDRH`, 18 min 15 s, 4 036 mots réf.) | tcpWER seg | tcpWER mot | cpWER | WER | Voix | RTFx total | Pic mémoire |
|---|---:|---:|---:|---:|---:|---:|---:|
| Référence PyTorch MPS FP16 (passe 1) | 10,51 % | 10,60 % | 10,36 % | 14,89 % | 3/3 | 2,12× | 7,03 Go |
| DiCoW natif `whisper.cpp` Metal FP16 (v2) | 11,15 % | 11,20 % | 10,90 % | 15,31 % | 3/3 | 2,67× | 3,94 Go |
| Écart natif − MPS | +0,64 pt | +0,60 pt | +0,54 pt | +0,42 pt | 0 | +26 % | −44 % |

- Instants des mots (DTW `WHISPER_AHEADS_LARGE_V3`, 3 559 mots appariés) : erreur médiane `90 ms`, p90 `240 ms`, `> 2 s` : `0,03 %`, `> 5 s` : `0,00 %`, `0 / 505` segments étalés.
- Fenêtres silencieuses sautées : `10 / 114`.
- Vérification Metal vs CPU sur un extrait de 60 s : 14 segments identiques mot pour mot (`exact_match=True`), donc l'écart ne vient pas du backend Metal.
- Seuil de parité demandé : `±0,2 pt` sur `tcpWER` (`10,31 %–10,71 %`). L'écart actuel (`+0,64 pt`) est en cours d'investigation (comparaison segment par segment avec MPS, alignement du décodage greedy sans fallback sur `worker.py`, vérification du mel et des jetons spéciaux).
