# Dictation latency: release to text (2026-12-02)

For ADR 056: how long after the user lets go of the dictation key the text is
ready, and what each candidate costs in memory. Exploration only: nothing in
the product changed, and no audio is in the repository.

## Setup

- Host: MacBook Air M5, 32 GB, macOS 27.2.1, on AC, Téo at the Mac (load
  average 12 to 14, the user active): every run under `nice -n 19`. Numbers
  are what a busy Mac gives, not a quiet one; the same Parakeet run gave 0.8 to
  0.9 s and then 0.2 s on the long French clip, ten minutes apart.
- Audio: six synthetic clips made with `say` (Thomas for French, Samantha for
  English), 16 kHz mono PCM16, as dictations are said: short (2.1 s and
  3.0 s), medium (8.0 s and 9.0 s) and long (16.9 s and 21.3 s). They were
  deleted after the run.
- Models: the files already on this Mac, cloned (APFS) into a scratch folder
  so Sondine's and Hex's own files were never opened by the runs.
- Each clip once to warm up, then twice measured; the median is given. The
  model is loaded before the first clip (a warm dictation).
- What is timed:
  - **Batch** (Parakeet, Whisper, Qwen3-ASR, Cohere): the audio is with the
    engine before the release (sent while the user speaks); the time is from
    the request to the text.
  - **Streaming** (Nemotron 3.5 ASR Streaming): the audio is fed in 160 ms
    blocks at the pace it is said; the time is from the last block to the
    final text (`transcribe_stream_finalize`), and « first text » is when the
    first words came after speech started.
  - **Apple** (`SpeechAnalyzer`, macOS 27): fed in 100 ms buffers at the pace
    it is said; the time is from the last buffer to the final result.
- Runtimes: speech.cpp 0.9.3 (the product's, worker protocol 3, `--device gpu
  --threads 2`, base64 chunks as the product's adapter sends them);
  transcribe.cpp at `anomalyco/transcribe.cpp@762cd9f` (the revision Hex
  pins at `1374f33`), built from source with Metal, driven by a small C
  program over its public C API.
- Memory: `phys_footprint` of the process after the runs. transcribe.cpp maps
  its weights from the file, which `phys_footprint` does not count: add the
  file's size for what the model occupies. speech.cpp copies them in.

## Release to text, warm (median, ms)

| Engine (runtime, weights)                                   | fr 3.0 s | fr 9.0 s | fr 21.3 s | en 2.1 s | en 8.0 s | en 16.9 s |
| ----------------------------------------------------------- | -------: | -------: | --------: | -------: | -------: | --------: |
| Parakeet TDT 0.6B v3 (speech.cpp, F16, the product's)       |       37 |       81 |  198–900¹ |       39 |       86 |   162–530 |
| Parakeet TDT 0.6B v3 (transcribe.cpp, Q8_0)                 |       98 |      201 |       474 |       68 |      154 |       308 |
| Nemotron 3.5 ASR Streaming 0.6B, streamed, lookahead 240 ms |       52 |       52 |        48 |       42 |       27 |        40 |
| Nemotron 3.5 ASR Streaming 0.6B, streamed, lookahead 1.04 s |      126 |       27 |        23 |       70 |       69 |        32 |
| Nemotron 3.5 ASR Streaming 0.6B, batch                      |       98 |      243 |       534 |      112 |      178 |       348 |
| Cohere Transcribe 03-2026 (Q8_0)                            |      176 |      336 |       796 |      132 |      251 |       452 |
| Qwen3-ASR 0.6B (Q8_0)                                       |      148 |      458 |      1020 |      159 |      344 |       784 |
| Whisper large-v3-turbo (Q8_0)                               |      826 |      761 |       946 |      734 |      786 |       844 |
| Apple SpeechTranscriber                                     |       —² |       —² |        —² |       56 |       87 |       108 |
| Apple DictationTranscriber                                  |       —² |       —² |        —² |       40 |      180 |       385 |

1. Two runs ten minutes apart, the Mac's load changing between them.
2. The French assets are not installed on this Mac; installing them is a
   download from Apple, which this study did not start.

Streamed Nemotron: the first words came 0.7 s after speech started with
240 ms of lookahead, 1.2 s with 1.04 s.

## Load and memory

| Engine                            |                  Load, warm file cache | Weights |                                                     Process footprint |
| --------------------------------- | -------------------------------------: | ------- | --------------------------------------------------------------------: |
| Parakeet v3 F16 (speech.cpp)      |                                  0.5 s | 1.26 GB |                                            1.32 GB (weights included) |
| Parakeet v3 Q8_0 (transcribe.cpp) |                                  0.4 s | 0.74 GB |                                         0.23 GB peak + mapped weights |
| Nemotron 3.5 ASR Streaming Q8_0   | 0.1–0.2 s (7.0 s the first time, cold) | 0.75 GB |                                         0.27 GB peak + mapped weights |
| Cohere Transcribe Q8_0            |                                  1.4 s | 2.41 GB |                                         0.17 GB peak + mapped weights |
| Qwen3-ASR 0.6B Q8_0               |                                  0.5 s | 0.85 GB |                                         0.37 GB peak + mapped weights |
| Whisper large-v3-turbo Q8_0       |                                  0.5 s | 0.89 GB |                                         0.16 GB peak + mapped weights |
| Apple SpeechAnalyzer              |                                < 0.1 s | system  | 6 MB in our process; the model lives in a system daemon, not measured |

## What was heard

Parakeet (both runtimes), Cohere, Whisper and streamed Nemotron at 240 ms
wrote the French clips word for word, with « 14h » for « quatorze heures »
(Parakeet, Cohere, Whisper) or the words (Nemotron, Qwen3-ASR). With 1.04 s of
lookahead and in batch, Nemotron dropped the full stop between the two French
sentences and wrote « Envoie moi » without its hyphen. On the long English
clip, Nemotron wrote « sink bud » or « sync bud » for « sync bug », as did
Apple's SpeechTranscriber (« sync bud ») and DictationTranscriber (« sink
bug »); Parakeet, Cohere, Whisper and Qwen3-ASR wrote « sync bug ». Six clips
of a synthetic voice say nothing about accuracy on Téo's voice: the FLEURS
runs (`asr-fleurs-2026-11-06.md`: Parakeet v3 4.7 % WER in French, 5.4 % in
English) and his own dictations (ADR 020: 95 % agreement with Hex's text) say
more.

## Reading

- Every candidate but Whisper gives a dictation's text in under half a
  second once the audio is with it. Parakeet in the product's worker is
  already there: 40 ms for a sentence, 0.2 s for 20 s when the Mac is not
  busy.
- Streaming makes the release-to-text time flat (about 50 ms whatever the
  length) and gives text during speech, at the cost of a second runtime and
  a 751 MB model the user downloads.
- A busy Mac multiplies the batch time by up to four on long dictations;
  streaming, which works while the user speaks, suffers less from it.
