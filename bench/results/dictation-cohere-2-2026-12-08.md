# Dictation: Cohere Transcribe 2 and 2 Nano (2026-12-08)

For ADR 056: how long the two new dictation models make the user wait after
the release, what they hold in memory, and what they write on silence.
No audio is in the repository.

## Setup

- Host: MacBook Air M5, 32 GB, macOS 27.2.1, Téo at the Mac (load average 4
  to 13 during the runs), every run under `nice -n 19`, a measured clip waiting
  while the 1-minute load average was 20 or more.
- Runtime: transcribe.cpp 0.6.0 at `anomalyco/transcribe.cpp@5c01a04` (Hex's
  branch `hex/0.6.0-cohere-v2`), built by `build:transcribe` (Metal, Release,
  kernels compiled ahead), Sondine's worker, through the product's engine
  (`createTranscribeEngine`, base64 chunks over protocol 3): the time is from
  the request to the text, the audio already sent, as in
  `dictation-latency-2026-12-02.md`.
- Weights: the pinned Q8_0 files, downloaded and checked by size and sha256;
  the other models are APFS clones of Hex's files into a scratch folder.
- Audio: six clips made with `say` (Thomas for French, Samantha for English),
  16 kHz mono PCM16, deleted after the run. Each clip once to warm up, then
  three times measured; the median is given. The language is named in the
  request, as when the user chooses one.

## Release to text, warm (median, ms)

| Model (Q8_0)                      | fr 2.4 s | fr 7.4 s | fr 14.9 s | en 2.5 s | en 5.5 s | en 12.8 s |      Load |
| --------------------------------- | -------: | -------: | --------: | -------: | -------: | --------: | --------: |
| Cohere Transcribe 2               |      109 |      173 |       314 |       90 |      146 |       279 | 1.2–1.6 s |
| Cohere Transcribe 2 Nano          |       55 |       92 |       178 |       52 |       77 |       133 | 0.3–1.1 s |
| Cohere Transcribe 03-2026         |      126 |      252 |       566 |      115 |      220 |       412 | 1.3–1.7 s |
| Nemotron 3.5 ASR Streaming, batch |       94 |      176 |       306 |      160 |      138 |       256 |     0.4 s |
| Whisper large-v3-turbo            |      791 |      833 |       935 |      983 |      892 |       958 |     1.7 s |

Every model wrote every word of every clip (one word of 24 missed by
Nemotron on the medium French clip). Without a language, both Cohere 2 models
wrote the same text as with one: they hear the language. They do not say
which (`languages` stays empty), as the GGUF card states.

`waitMs` for Settings: Cohere Transcribe 2 230 ms, Nano 130 ms (the clips of
5 to 15 s).

## Memory

`phys_footprint` of the worker after a 15 s French clip; the weights are
mapped from the file and sit in the page cache beside it.

| Model                     | Weights | Footprint (peak) |
| ------------------------- | ------: | ---------------: |
| Cohere Transcribe 2       | 2.35 GB |           136 MB |
| Cohere Transcribe 2 Nano  |  528 MB |           110 MB |
| Cohere Transcribe 03-2026 | 2.41 GB |           130 MB |

## Silence

3 s of digital silence and of faint noise (about -60 dBFS), straight to the
engine, without a language, then with French and English named:

| Model                     | Silence, auto | Silence, fr / en                                                                              | Noise                       |
| ------------------------- | ------------- | --------------------------------------------------------------------------------------------- | --------------------------- |
| Cohere Transcribe 2       | nothing       | nothing                                                                                       | nothing                     |
| Cohere Transcribe 2 Nano  | nothing       | « Et puis, on va aller voir ce que ça donne. » / « And then we have the, the, the, the, the » | nothing                     |
| Cohere Transcribe 03-2026 | nothing       | an invented French sentence / nothing                                                         | a subtitle credit in French |
| Whisper large-v3-turbo    | « you »       | a subtitle credit / « you »                                                                   | dots                        |

Nano writes words on silence when it is told the language, as Hex saw with
its raw CLI. Through Sondine's dictation (the controller, its session and
the real worker), with the helper's gate open on silence (the worst case: a
click opened it), Nano delivered those sentences in French and English. The
session now asks the model nothing when the dictation holds no speech
(`hasSpeech`, the test the pieces already used): both models then end in
« Rien entendu » for silence and noise, in every language, and write the
spoken clip in full.

## transcribe.cpp 0.6.0

- The worker builds unchanged against 0.6.0: every function it calls is
  still there, and the structures it fills are set by their `_init`.
- ggml 1.1 runs conv_2d through the tensor API on M5
  (`kernel_conv_2d_mm_tensor_*`), but its CMake leaves conv.metal out of
  `ggml-tensor.metallib` when the kernels are compiled ahead: Nemotron
  Streaming's first conv_2d found no kernel and the worker aborted at load.
  The build script now compiles conv.metal for the tensor API and links it
  into `ggml-tensor.metallib`. Hex embeds the kernel sources instead and is
  not affected.
- `transcribe.real.test.ts` passes for the five models (Cohere Transcribe 2,
  2 Nano, 03-2026, Nemotron Streaming, Whisper) and the protocol test.
