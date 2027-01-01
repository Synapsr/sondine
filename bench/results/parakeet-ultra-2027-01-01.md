# Parakeet Ultra against Parakeet v3 (2027-01-01)

For ADR 019's amendment: before Ultra takes v3's place for live text and
dictation, is it worse anywhere else than in the French meetings where it
won (`live-voices-2026-12-31.md`, part 3: 26.3 % tcpWER against 31.5 %)?
The bar: no language more than 0.5 point worse, nothing more than 10 %
slower. No audio and no transcript is in the repository.

## Setup

- Host: Apple M2, 16 GB, macOS 27.2.1, on AC, another agent's bench working
  on the same Mac at times (1-min load 5 to 28). Every timed run started only
  with the 1-min load under 20 and the GPU under 20 % busy, under
  `nice -n 10`; v3 and Ultra were timed in alternating order.
- Runtime: speech.cpp 0.9.3, the pinned executable, the product's worker
  (`createSpeechWorkerEngine`, `--device gpu --threads 4`).
- Weights: v3, `sakasegawa/parakeet-tdt-0.6b-v3-GGUF@b7ed82d` F16; Ultra,
  `Synapsr/parakeet-ultra-speech-cpp-gguf@8315d48` F16 (1 255 370 656 bytes),
  both checked by sha256.

## FLEURS (`asr run`)

100 sentences of each test split, no language named, scored with `fr-norm`
(the French path for French, the English path for the others), pooled WER
and its 95 % bootstrap interval:

| Language | v3    | Ultra | Ultra − v3 | v3, 95 %    | Ultra, 95 % |
| -------- | ----- | ----- | ---------: | ----------- | ----------- |
| fr       | 4.7 % | 4.0 % |    −0.7 pt | 3.5 – 6.2 % | 3.0 – 5.3 % |
| en       | 5.4 % | 4.8 % |    −0.6 pt | 4.1 – 6.8 % | 3.6 – 5.9 % |
| es (419) | 4.0 % | 3.8 % |    −0.2 pt | 2.9 – 5.1 % | 2.8 – 4.9 % |
| de       | 5.4 % | 5.1 % |    −0.3 pt | 4.2 – 6.6 % | 3.8 – 6.5 % |
| it       | 2.5 % | 2.3 % |    −0.2 pt | 1.8 – 3.3 % | 1.5 – 3.1 % |
| pt (BR)  | 6.4 % | 5.6 % |    −0.8 pt | 4.7 – 8.6 % | 4.0 – 7.7 % |

Ultra is ahead in all six; the intervals overlap, so the direction is what
holds, and no language is worse. v3's French and English are those of
`asr-fleurs-2026-11-06.md` again.

**« ⁇ »**: in the raw text, Ultra writes SentencePiece's unknown piece 24
times over the 600 sentences (12 in French, in 6 sentences), v3 once. It
stands for punctuation its tokenizer lacks: guillemets, parentheses, a colon
or semicolon between two clauses; never inside a word. `fr-norm` drops it,
so the WER above is not changed by it; the product removes it at the
engine's output (`withoutUnknownMarks`).

**Throughput** is not a result here: the other agent's work moved it more
than the model did (Spanish at 17× real time for v3 and 44× for Ultra, the
same 100 sentences). Compute over the 600 sentences: v3 300 s, Ultra 254 s.
Peak memory is the same, 1.29 to 1.33 GB for both. Dictation below is the
timing that counts, measured with the load checked before each run.

## Dictation: release to text (`latency-bench.test.ts`)

Sondine's own dictation, real (the controller, its session, the shared
worker, Dictate's handle first), the helper simulated: French `say` clips of
about 3, 8 and 17 s written at the pace they are said, the key released
150 ms after the last word, the 200 ms tail. Ten runs of each, median and
95th percentile, ms:

| Room              | Model | 3 s       | 8 s       | 17 s      |
| ----------------- | ----- | --------- | --------- | --------- |
| Silent, 1st pass  | v3    | 194 / 318 | 273 / 392 | 378 / 401 |
| Silent, 1st pass  | Ultra | 128 / 132 | 260 / 327 | 377 / 394 |
| Silent, 2nd pass  | Ultra | 129 / 132 | 257 / 318 | 381 / 416 |
| Silent, 2nd pass  | v3    | 128 / 130 | 268 / 320 | 380 / 385 |
| Pink noise −45 dB | v3    | 129 / 231 | 245 / 257 | 368 / 566 |
| Pink noise −45 dB | Ultra | 129 / 130 | 243 / 295 | 376 / 384 |

The load rose to 28 during v3's first pass (other programs); its second pass
is the fair one. Ultra is at most 2 % slower on a median (17 s under noise),
inside the runs' own spread. Every delivered text equalled one pass over
exactly the audio the helper wrote, for both, and the pass started at the
release was kept in 29 or 30 of 30.

From the request to the text, the audio already with the engine (the
measure `waitMs` is read from), six warm runs each:

| Model | 7.4 s clip | 11.8 s clip |  Load |
| ----- | ---------: | ----------: | ----: |
| v3    |     128 ms |      214 ms | 1.8 s |
| Ultra |     131 ms |      215 ms | 1.7 s |

Ultra's `waitMs` is 170 (the mean of the two medians, as Cohere's was read).

## Short dictations and French with English words

The comparison script's test base (`compare-parakeet-bench.test.ts`,
`SONDINE_COMPARE_MAKE`): 12 short French sentences said under 3 s and 10
French sentences with English words (« backlog », « pull request »,
« dashboard »…), each by three macOS voices (Thomas, Jacques, Flo), 66
dictations, 162 s; WER against the sentence said, `fr-norm`'s French path:

| Set                              |   n | v3     | Ultra  |
| -------------------------------- | --: | ------ | ------ |
| Short, under 3 s                 |  36 | 16.7 % | 14.4 % |
| French with English words, > 3 s |  30 | 15.9 % | 13.6 % |
| All                              |  66 | 16.1 % | 13.8 % |

Both wrote the same words for 46 of the 66; Ultra was closer to what was
said for 9, v3 for 5. Neither left one empty. Compute per dictation: median
54 ms for v3, 52 ms for Ultra. Synthetic voices read English words the
French way, so these rates are high for both; they rank only.

On a real Sondine the kept text was mostly written by v3, which then scores
against itself. With `SONDINE_REFERENCE_MODEL` (and
`SONDINE_TRANSCRIBE_BINARY`), Cohere Transcribe 2 through transcribe.cpp
hears every dictation too, last and alone, and judges instead: each model's
WER against its text (all, short, longer), the dictations each is closer on,
and the share where each writes a common English word the reference does
not have (`slips.py`'s list). Not run here: neither the model nor the worker
is on this Mac.

## Silence, noise, memory

3 s of digital silence and of white noise at −60 and −45 dBFS, straight to
the engine, without a language, then with French and with English named:
neither model wrote anything, in any of the nine cases. The worker after a
long clip: `phys_footprint` 1 275 MB (v3) and 1 276 MB (Ultra), peak 1 277 MB
for both.

## Annotate (`annotate-live-bench.test.ts`)

A 10-minute synthetic call, 39 % voiced, the requests LiveTranscriber makes,
16 « regarde ici » in it:

| Model | Heard | Delay, median / p95 | Request, median / p95 | Worker CPU | Resident |
| ----- | ----: | ------------------: | --------------------: | ---------: | -------: |
| v3    | 16/16 |    1 127 / 2 038 ms |           84 / 107 ms |      3.0 s | 1 287 MB |
| Ultra | 16/16 |    1 129 / 2 036 ms |           84 / 108 ms |      3.1 s | 1 309 MB |

Ultra hears every phrase, and no later.

## Not measured

- The GPU's time and power (no root); the live-voices study measured them
  on a real meeting: 9.5 % and 0.74 W for Ultra, 9.4 % and 0.73 W for v3.
- The maintainer's own dictations: the comparison script is for that, on a
  private copy of the database, numbers only.
