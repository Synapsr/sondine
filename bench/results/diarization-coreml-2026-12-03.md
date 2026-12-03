# Speakers for a light tier: Nemotron-3-Diarization in Core ML (2026-12-03)

Can a Mac with 8 or 16 GB, which has no local final transcription today
(Nemotron 30B needs 17 to 19 GB), get text with voices from a light engine
and a diarizer? Same eight SUMM-RE meetings as `asr-meetings-2026-11-06.md`.

## Setup

- Host: MacBook Air M5 (`Mac17,4`), 32 GB, macOS 27.2.1, in use by its owner
  the whole time, with Sondine running. Diarizers ran on battery; the
  Parakeet timed pass ran on AC. Load (1 min) and swap growth are given next
  to each cost: these costs are noisy, not a quiet-Mac figure.
- Gate for each run: 4 GB available per `vm_stat` (free, inactive,
  purgeable) to start, 2 GB to go on, memory pressure below critical; every
  process under `nice -n 19`. A run cut by the gate starts its meeting again
  (3 cuts, all at the first launch, before the 2 GB floor).
- Corpus: eight SUMM-RE test meetings, 2 h 38 min, close-talk tracks summed
  into one mix.
- Diarizers:
  - Core ML: predict-woo/Nemotron-3-Diarization-CoreML (revision `593ff02`,
    0.21 GB bundle), runtime `nemotron-diarization-coreml` at `859056f`
    (Apache-2.0, weights OpenMDW-1.1), Neural Engine, streamed at 1.04 s.
    Built for the bench only; nothing added to the app.
  - speech.cpp 0.9.3's GGUF Sortformer, offline (27.2 s chunks) and low
    latency.
- Engines: Parakeet TDT 0.6B v3 F16 and Qwen3-ASR 1.7B Q8_0 in speech.cpp
  0.9.3.
- Scoring: DER on 10 ms frames, collar 0, overlapped speech counted,
  one-to-one speaker mapping. MeetEval 0.4.3 tcpWER (collar 5 s) and cpWER,
  `fr-norm/1`.
- Commands: `asr diarize`, `asr diarized`, `asr diarization-report`
  (`apps/bench/README.md`).

## Diarization

| Diarizer               | DER    | Missed | False alarm | Confusion | Speakers found / true | RTFx   | Peak    | Load (1 min, max) | Swap growth |
| ---------------------- | ------ | ------ | ----------- | --------- | --------------------- | ------ | ------- | ----------------- | ----------- |
| Core ML (ANE)          | 13.8 % | 11.7 % | 1.7 %       | 0.4 %     | right in 8 of 8       | 26.8×  | 0.35 GB | 65.8              | 0.41 GB     |
| Sortformer offline     | 13.6 % | 11.6 % | 1.7 %       | 0.2 %     | right in 8 of 8       | 167.0× | 0.59 GB | 43.6              | 0.00 GB     |
| Sortformer low latency | 13.8 % | 11.7 % | 1.7 %       | 0.4 %     | right in 8 of 8       | 10.4×  | 0.57 GB | not recorded      | –           |

Core ML gains nothing in quality over speech.cpp's Sortformer: 13.8 %
against 13.6 % DER, the same as Sortformer in low latency, the same speaker
counts. Its only possible gain is cost: on this Mac it was slower (26.8×
against 167×) and 0.24 GB lighter in footprint. Neural Engine memory may not
appear in `footprint`. Missed speech dominates (11.7 %); in SUMM-RE's
reference, pauses inside an utterance count as speech.

Per meeting, DER (Core ML / Sortformer offline): 007a 12.7 / 11.9,
012c 13.4 / 13.2, 013c 14.8 / 14.5, 024c 12.2 / 12.1, 047a 10.7 / 10.8,
077c 13.7 / 13.5, 093c 10.8 / 10.8, 102a 20.8 / 20.4.

## Words given to voices

Three paths, each with both diarizers:

- Region majority: speech.cpp's `asr --vad --diarize` regions, each region's
  text to the voice that speaks most in it (the November figure). An
  overlap goes to the voice with the most time in the region.
- Word time: each word to the voice active under it (most overlap, else
  nearest). Parakeet's words are timed by a timed pass, each Silero region
  transcribed as a file with `--timestamps`. speech.cpp 0.9.3 gives no token
  times for `--vad` regions, and Qwen3-ASR refuses `--timestamps`. Qwen3's
  times are spread over each region by character length, an approximation.
  An overlap goes to the voice with the most time under the word.
- Split, the product path: Silero regions cut where the diarizer's main
  voice changes, each piece transcribed alone and given that voice. Pieces
  under 0.5 s join the piece before. In an overlap, the voice that held the
  floor keeps it until it stops, so the overlapping voice's words go to it.

No forced aligner is usable locally: speech.cpp 0.9.3 has none.

| Engine         | Speakers from                        | WER    | Deleted | Inserted | cpWER  | tcpWER          |
| -------------- | ------------------------------------ | ------ | ------- | -------- | ------ | --------------- |
| Qwen3-ASR 1.7B | region majority, Sortformer          | 26.0 % | 17.8 %  | 1.6 %    | 41.2 % | 43.9 %          |
| Qwen3-ASR 1.7B | region majority, Core ML             | 26.0 % | 17.8 %  | 1.6 %    | 41.5 % | 44.2 %          |
| Qwen3-ASR 1.7B | word time, Sortformer (interpolated) | 26.0 % | 17.8 %  | 1.6 %    | 34.5 % | 36.3 %          |
| Qwen3-ASR 1.7B | word time, Core ML (interpolated)    | 26.0 % | 17.8 %  | 1.6 %    | 34.9 % | 36.7 %          |
| Qwen3-ASR 1.7B | split, Sortformer                    | 28.3 % | 18.2 %  | 1.7 %    | 29.6 % | 30.2 %          |
| Qwen3-ASR 1.7B | split, Core ML                       | 28.3 % | 18.3 %  | 1.7 %    | 29.9 % | 30.4 %          |
| Parakeet 0.6B  | region majority, Sortformer          | 42.1 % | 31.6 %  | 1.5 %    | 50.0 % | 51.8 %          |
| Parakeet 0.6B  | region majority, Core ML             | 42.1 % | 31.6 %  | 1.5 %    | 50.3 % | 52.2 %          |
| Parakeet 0.6B  | word time, Sortformer                | 37.4 % | 25.7 %  | 2.2 %    | 38.8 % | 39.5 %          |
| Parakeet 0.6B  | word time, Core ML                   | 37.4 % | 25.7 %  | 2.2 %    | 39.2 % | 39.9 %          |
| Parakeet 0.6B  | split, Sortformer                    | 32.2 % | 19.0 %  | 2.7 %    | 33.2 % | 33.8 %          |
| Parakeet 0.6B  | split, Core ML                       | 32.1 % | 18.9 %  | 2.7 %    | 33.3 % | 33.9 %          |
| Nemotron 30B   | its own speakers (2026-11-06, -09)   | 26.5 % | 7.9 %   | 9.2 %    | 17.6 % | 19.0 % / 17.9 % |

The two effects, apart. Attribution alone, the same text: Qwen3 region
majority to word time, 43.9 to 36.3 % tcpWER. Text and attribution
together: split, 30.2 %.

Parakeet's text changes with the path. Speaker-agnostic WER is 42.1 % in
`asr --vad`, 37.4 % with the same Silero regions as files, and 32.1 %
with the regions cut at voices: cutting at voice changes also helps
Parakeet's text. Its tcpWER is 39.5 % with word times, 33.8 % split.

Per meeting, tcpWER, split:

| Engine · diarizer     | 007a   | 012c   | 013c   | 024c   | 047a   | 077c   | 093c   | 102a   |
| --------------------- | ------ | ------ | ------ | ------ | ------ | ------ | ------ | ------ |
| Qwen3 · Sortformer    | 32.6 % | 27.6 % | 31.5 % | 23.1 % | 21.7 % | 34.9 % | 25.4 % | 39.3 % |
| Qwen3 · Core ML       | 34.7 % | 27.6 % | 30.9 % | 23.2 % | 21.4 % | 34.8 % | 25.2 % | 39.0 % |
| Parakeet · Sortformer | 36.0 % | 30.2 % | 33.9 % | 29.7 % | 28.7 % | 35.4 % | 32.6 % | 39.9 % |
| Parakeet · Core ML    | 37.5 % | 30.1 % | 33.3 % | 29.0 % | 28.6 % | 35.1 % | 32.6 % | 40.4 % |

## Cost on this Mac

| Engine         | Pass                     | RTFx (pass) | Peak (pass) | RTFx with its diarizer | Peak in a row / at once | Wall     | Load (1 min, max) | Swap growth     |
| -------------- | ------------------------ | ----------- | ----------- | ---------------------- | ----------------------- | -------- | ----------------- | --------------- |
| Qwen3-ASR 1.7B | regions (own Sortformer) | 8.0×        | 2.81 GB     | –                      | –                       | 19.7 min | 65.0              | 0.79 GB         |
| Qwen3-ASR 1.7B | split, Sortformer        | 4.2×        | 2.26 GB     | 4.1×                   | 2.26 / 2.85 GB          | 37.4 min | 478.4             | 4.01 GB (noisy) |
| Qwen3-ASR 1.7B | split, Core ML           | 5.8×        | 2.26 GB     | 4.8×                   | 2.26 / 2.61 GB          | 27.2 min | 97.7              | 1.61 GB (noisy) |
| Parakeet 0.6B  | regions (own Sortformer) | 43.5×       | 1.86 GB     | –                      | –                       | 3.6 min  | 34.9              | 1.84 GB (noisy) |
| Parakeet 0.6B  | timed                    | 44.7×       | 1.34 GB     | –                      | –                       | 3.5 min  | 226.4             | −0.02 GB        |
| Parakeet 0.6B  | split, Sortformer        | 50.0×       | 1.32 GB     | 38.5×                  | 1.32 / 1.91 GB          | 3.2 min  | 46.8              | 0.45 GB         |
| Parakeet 0.6B  | split, Core ML           | 34.8×       | 1.32 GB     | 15.1×                  | 1.32 / 1.67 GB          | 4.5 min  | 51.0              | 0.41 GB         |

The split pass includes its Silero VAD run. "In a row" is the diarizer then
the pass, "at once" both loaded together.

runner-mac-01 (M2, 16 GB) was not measured: its load stayed around 8
(rule: under 2). Nothing was copied to it.

## Reading

- ADR 018's rule (a cheaper engine within 2 points of tcpWER): not met. The
  best light pair, Qwen3-ASR 1.7B split at voices, has a tcpWER of 30.2 %,
  12.3 points above Nemotron's 17.9 %. Parakeet split: 33.8 %.
- Against nothing local: a Mac under 17 GB gets no final transcription
  today. The light pair gives text with voices at 30.2 % tcpWER, with right
  speaker counts in 8 of 8 meetings, at a peak of 2.3 GB in a row
  (2.9 GB at once) and 4 to 5× real time on this Mac under load.
- The gain comes from the attribution path, not from the diarizer. Split
  instead of region majority: −13.7 points of tcpWER for Qwen3, −18.0 for
  Parakeet. Core ML instead of Sortformer: +0.1 to +0.4 points.
- Core ML's possible gain is running on the Neural Engine instead of the
  GPU. That contention with the engine was not measured here.

## Not settled

- Costs were measured on a Mac in use, at loads from 35 to 478. Three
  passes grew swap by more than 1 GB. RTFx figures are lower bounds of a
  quiet Mac's, and the ranking between Core ML and Sortformer in speed may
  change on a quiet Mac.
- Nothing was measured on an 8 or 16 GB Mac. On those, the peaks above sit
  next to Sondine and the user's apps.
- `footprint` may not count Neural Engine or Metal buffers the same way, so
  the Core ML and Sortformer peaks may not compare directly.
- Qwen3's word-time row rests on interpolated times.
- The low-latency Sortformer's cost comes from an earlier noisy run, with no
  load recorded.
- SUMM-RE's reference counts pauses inside an utterance as speech. This
  raises missed speech in every DER above alike.
- Eight meetings, one corpus, French only.
