# Target-speaker ASR + Nemotron-3-Diarization on SUMM-RE (2026-12-12)

Can a lightweight, zero-training assembly of a modern diarizer and a
diarization-conditioned ASR meet ADR 018's revisit rule (within 2 points of
Nemotron 3.5 Transcribe 30B's 17.9 % tcpWER) at a fraction of its 19 GB
memory cost and across 99 languages?

Same eight SUMM-RE test meetings as `asr-meetings-2026-11-06.md` and
`diarization-coreml-2026-12-03.md` (2 h 38 min, 31,704 reference words,
3–4 speakers, 14–39 % overlapping words).

## Setup

- Host: Linux x86-64, NVIDIA RTX 5080 (16 GB VRAM), CUDA 12.8, PyTorch 2.11.
- Corpus: eight SUMM-RE test meetings (`007a_ECRH`, `012c_EBPZ`, `013c_EAPD`,
  `024c_EBPH`, `047a_EDRH`, `077c_EBPH`, `093c_EBPZ`, `102a_EBRH`), close-talk
  tracks summed into one 16 kHz mono mix.
- Scoring: exact Sondine `fr-norm/1` normalizer + MeetEval 0.4.3 `tcpWER`
  (collar 5 s), `cpWER`, and speaker-agnostic `WER`. Oracle self-check on the
  reference: `0.00 %` across all three metrics, `31,704` words, `8/8` speakers.
- Diarization scoring: 10 ms frame DER, collar 0 s (overlapped speech counted,
  one-to-one speaker mapping), matching `diarization-coreml-2026-12-03.md`.
- Note on speed (`RTFx`): runs marked `(solo)` ran on an idle RTX 5080; runs
  marked `(shared)` ran while another CUDA job occupied ~8.6 GB of VRAM and
  are lower bounds on throughput.

## Standalone diarizers (SUMM-RE, collar 0 s strict)

| Diarizer                                     | DER (0 s) | Missed  | False alarm | Confusion | DER (0.25 s) | Speakers exact | RTFx (5080) | Peak VRAM | License      |
| -------------------------------------------- | --------- | ------- | ----------- | --------- | ------------ | -------------- | ----------- | --------- | ------------ |
| `nvidia/Nemotron-3-Diarization` (99M, bf16)  | 13.54 %   | 11.61 % | 1.68 %      | 0.24 %    | 8.07 %       | 8/8            | 1,454×      | 0.31 GB   | OpenMDW-1.1  |
| `Nemotron-3-Diarization` (GGUF, M5 ref)      | 13.60 %   | 11.60 % | 1.70 %      | 0.20 %    | –            | 8/8            | 167× (M5)   | 0.59 GB   | OpenMDW-1.1  |
| `BUT-FIT/diarizen-wavlm-large-s80-md-v2`     | 14.44 %   | 9.91 %  | 2.55 %      | 1.98 %    | 7.19 %       | 5/8            | 14.2×       | 3.18 GB   | CC-BY-NC-4.0 |
| `nvidia/diar_streaming_sortformer_4spk-v2.1` | 15.40 %   | 10.85 % | 3.56 %      | 0.99 %    | 7.58 %       | 6/8            | 383×        | 1.52 GB   | NVIDIA Open  |
| `BUT-FIT/diarizen-wavlm-base-s80-md`         | 18.67 %   | 13.04 % | 3.04 %      | 2.60 %    | 9.80 %       | 6/8            | 21.1×       | 2.25 GB   | CC-BY-NC-4.0 |
| `pyannote/speaker-diarization-community-1`   | 22.31 %   | 6.22 %  | 10.23 %     | 5.86 %    | 10.15 %      | 7/8            | 29.1×       | 2.86 GB   | CC-BY-4.0    |
| `pyannote/speaker-diarization-3.1`           | 22.35 %   | 6.22 %  | 10.23 %     | 5.91 %    | 10.06 %      | 6/8            | 27.7×       | 2.86 GB   | MIT          |

`Nemotron-3-Diarization 99M` reproduces Sondine's GGUF figure within 0.06 pts
(`13.54 %` vs `13.60 %`), holds speaker confusion to `0.24 %`, finds the right
number of speakers in 8 of 8 meetings, and supports up to 8 speakers natively
(against 4 for `Sortformer v2.1`).

## ASR + diarization (SUMM-RE, sorted by tcpWER)

| Engine + diarizer                                            | Params    | tcpWER      | cpWER       | WER         | Deleted   | Speakers | RTFx (5080)        | Peak VRAM   | License       |
| ------------------------------------------------------------ | --------- | ----------- | ----------- | ----------- | --------- | -------- | ------------------ | ----------- | ------------- |
| Nemotron 3.5 Transcribe 30B IQ4_NL (Sondine ref, M5)         | 30 B      | 17.90 %     | 17.60 %     | 26.50 %     | 7.9 %     | 8/8      | 2.7× (M5)          | 19.0 GB     | OpenMDW-1.1   |
| _Diagnostic:_ `DiCoW_v3_3_large` + _oracle diarization_      | 1.6 B     | 18.29 %     | 17.87 %     | 18.46 %     | 3.7 %     | 8/8      | 29.1× (solo)       | 3.98 GB     | CC-BY-4.0     |
| **`DiCoW_v3_3_large` + `Nemotron-3-Diarization 99M`**        | **1.7 B** | **18.33 %** | **18.11 %** | **22.04 %** | **6.1 %** | **8/8**  | **27.6×\* (solo)** | **3.93 GB** | **CC-BY-4.0** |
| `DiCoW_v3_3_large` + `Sortformer v2.1 offline`               | 1.7 B     | 20.72 %     | 20.37 %     | 23.39 %     | 6.3 %     | 7/8      | 27.6× (solo)       | 3.98 GB     | CC-BY-4.0     |
| `SE-DiCoW` + `Nemotron-3-Diarization 99M`                    | 1.2 B     | 21.68 %     | 21.37 %     | 24.69 %     | 8.4 %     | 8/8      | 23.1× (shared)     | 2.80 GB     | Apache-2.0    |
| `DiCoW_v3_MLC` + `Sortformer v2.1 offline`                   | 1.1 B     | 22.68 %     | 22.17 %     | 25.30 %     | 7.8 %     | 6/8      | 11.1× (shared)     | 2.16 GB     | CC-BY-4.0     |
| `SE-DiCoW` + `Sortformer v2.1 offline`                       | 1.2 B     | 22.69 %     | 22.31 %     | 24.85 %     | 9.2 %     | 7/8      | 11.3× (shared)     | 2.66 GB     | Apache-2.0    |
| `Cohere Transcribe 2.0` + `DiariZen Large v2` (word)         | 2.1 B     | 25.46 %     | 24.62 %     | 21.02 %     | 14.6 %    | 7/8      | 13.1× (solo)       | 5.27 GB     | NC (diar)     |
| `Cohere Transcribe 2.0` + `Sortformer v2.1 offline` (word)   | 2.1 B     | 26.01 %     | 25.25 %     | 21.02 %     | 14.6 %    | 6/8      | 122.0× (solo)      | 5.27 GB     | Apache-2.0    |
| `MOSS-Transcribe-Diarize 0.9B` (5 min + Sortformer stitched) | 1.0 B     | 26.08 %     | 25.50 %     | 23.70 %     | 14.7 %    | 8/8      | 8.6× (shared)      | 2.80 GB     | Apache-2.0    |
| `VibeVoice-ASR-HF` (8.3 B, 4-bit NF4, single-pass 20 min)    | 8.3 B     | 26.51 %     | 26.17 %     | 26.44 %     | 15.1 %    | 8/8      | 5.4× (solo)        | 8.61 GB     | MIT           |
| `Cohere 2.0 Nano` + `Sortformer v2.1 offline` (word)         | 0.55 B    | 27.98 %     | 27.24 %     | 23.34 %     | 15.3 %    | 6/8      | 82.2× (shared)     | 1.52 GB     | Apache-2.0    |
| Qwen3-ASR 1.7B + Sortformer (Sondine light tier ref, M5)     | 1.8 B     | 30.20 %     | 29.60 %     | 28.30 %     | 18.2 %    | 8/8      | 4.1× (M5)          | 2.34 GB     | Apache-2.0    |
| `MOSS-Transcribe-Diarize 0.9B` (single-pass 20 min)          | 0.9 B     | 30.76 %     | 30.17 %     | 23.33 %     | 14.3 %    | 8/8      | 8.1× (solo)        | 5.42 GB     | Apache-2.0    |
| `Cohere Transcribe 2.0` + `Pyannote community-1` (word)      | 2.0 B     | 31.11 %     | 29.76 %     | 21.02 %     | 14.6 %    | 7/8      | 25.1× (solo)       | 5.27 GB     | CC-BY-4.0     |
| `Whisper-large-v3-turbo` + `Sortformer v2.1 offline` (word)  | 0.9 B     | 31.30 %     | 30.48 %     | 25.80 %     | 18.1 %    | 6/8      | 8.9× (shared)      | 2.30 GB     | MIT           |
| `Whisper-large-v3-turbo` + `Pyannote community-1` (WhisperX) | 0.9 B     | 36.04 %     | 34.44 %     | 25.80 %     | 18.1 %    | 7/8      | 6.9× (shared)      | 2.86 GB     | CC-BY-4.0     |
| `VibeVoice-ASR-Streaming-1.5B` (bf16)                        | 1.5 B     | 78.63 %     | 72.64 %     | 43.99 %     | 14.6 %    | 4/8      | 15.4× (solo)       | 6.14 GB     | MIT           |

\* `DiCoW_v3_3_large` ran at `27.6×` on an idle RTX 5080 with `Sortformer v2.1`
and `29.1×` with oracle diarization; the `Nemotron-3-Diarization` pass ran at
`11.6×` while another GPU workload was active (`Nemotron-3-Diarization` itself
took 6.5 s total = `1,454×`).

Per meeting, `tcpWER` for `DiCoW_v3_3_large + Nemotron-3-Diarization 99M`:

| Meeting   | WER    | cpWER  | tcpWER | Speakers |
| --------- | ------ | ------ | ------ | -------- |
| 007a_ECRH | 24.4 % | 18.8 % | 19.0 % | 4/4      |
| 012c_EBPZ | 19.4 % | 18.4 % | 18.6 % | 3/3      |
| 013c_EAPD | 28.9 % | 22.9 % | 23.0 % | 4/4      |
| 024c_EBPH | 16.0 % | 11.0 % | 11.0 % | 3/3      |
| 047a_EDRH | 15.0 % | 10.5 % | 10.7 % | 3/3      |
| 077c_EBPH | 24.0 % | 22.5 % | 22.8 % | 4/4      |
| 093c_EBPZ | 19.6 % | 17.6 % | 17.8 % | 3/3      |
| 102a_EBRH | 25.7 % | 22.1 % | 22.5 % | 4/4      |

## Reading

- **ADR 018's revisit bar is met (+0.43 pts vs Nemotron 30B).**
  `DiCoW_v3_3_large` (1.6 B) conditioned by Sondine's existing
  `Nemotron-3-Diarization 99M` achieves **18.33 % tcpWER** (`18.11 %` cpWER,
  `8/8` speakers), within **0.43 points** of Nemotron 3.5 Transcribe 30B
  (`17.90 %`) and within **0.04 points** of oracle diarization (`18.29 %`), at
  **3.93 GB peak VRAM** (5× smaller) and across Whisper-large-v3's **99
  languages**.
- **Why target-speaker conditioning beats every modular pipeline.** Even the
  strongest raw ASR tested (`Cohere Transcribe 2.0`, `21.02 %` WER) deletes
  `14.6 %` of words during overlapping speech (`25.46–26.01 %` tcpWER).
  DiCoW's diagonal STNO encoder conditioning cuts deletions to `6.08 %` (lower
  than Nemotron 30B's `7.9 %`).
- **Diarizer confusion dominates target-speaker ASR quality.** Switching DiCoW
  from `Sortformer v2.1` (`0.99 %` confusion, `6/8` speakers) to
  `Nemotron-3-Diarization 99M` (`0.24 %` confusion, `8/8` speakers) cut
  `tcpWER` by **−2.39 points** (`20.72 % → 18.33 %`), with `−9.7 pts` on the
  heaviest-overlap meeting (`102a_EBRH`: `32.2 % → 22.5 %`).
- **Apache-2.0 lighter sibling.** `SE-DiCoW` (1.1 B, Apache-2.0) paired with
  `Nemotron-3-Diarization 99M` reaches `21.68 %` tcpWER at `2.80 GB` VRAM and
  `8/8` speakers — `−8.5 pts` ahead of ADR 062's `Qwen3-ASR 1.7B` tier
  (`30.20 %`).

## Not settled

- Measured on Linux CUDA (RTX 5080, BF16), not on macOS Apple Silicon. Local
  macOS desktop support requires adding DiCoW's diagonal FDDT layers to a
  native Metal/GGUF or MLX runtime (`speech.cpp` / `transcribe.cpp` do not
  implement FDDT today).
- Eight SUMM-RE meetings, French only, close-talk tracks summed. Real
  far-field single-mic meetings and non-French languages remain to be measured
  on the golden test split.
- `dicow-worker` synthesizes proportional word times inside each Whisper
  timestamped segment (no separate forced aligner).
