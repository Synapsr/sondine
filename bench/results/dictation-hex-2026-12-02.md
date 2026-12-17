# Dictation: Parakeet against Hex on Téo's own dictations (2026-12-02)

For ADR 056 (« Measured before Accepted »): what Sondine's proposed
dictation engine writes, and how fast, on the dictations Téo made with Hex.
Read only, numbers only: no text, word, name or audio left the scratch
folder, and everything copied there was deleted after the run.

## Setup

- Host: MacBook Air M5, 32 GB, macOS 27.2.1, Téo at the Mac and other
  agents building: load average 35 at the start, 60 during the main run,
  166 at the end. Every run used `nice -n 19`, so these are the numbers of a
  very busy Mac. Hex's own times come from its history and were measured
  when each dictation was made, under whatever load the Mac had then.
- Data: Hex's `history.json` (read only) holds 811 dictations, all it keeps,
  from 2026-11-25 to 2026-12-02. That is 7.5 days, not 14. Models in the
  history: « Cohere Transcribe » (769) and « Nemotron 3.5 ASR » (42). All
  the dictations kept below were made with Cohere Transcribe. Hex's
  `raw_text` and `final_text` were the same for each of them (no
  replacements).
- Matching: Hex's end of speech is `timestamp_ms − total_ms` and its start
  `audio_ms` before that (ADR 020). The microphone track that covers the
  span is the one Sondine stored Hex's text on, when it did. Wall time was
  turned into samples by the nearest chunk clock. Database: a
  `sqlite3 .backup` copy, opened read only. Audio: the repo's
  `readTrackAudio` over the spool and the archive (read only, CRC checked).
- Kept: **270 dictations** with their microphone audio complete, on 4 days.
  Hex's text was stored by Sondine for 243 of them (`dictation-text:anomaly.hex`).
  Left out: 515 made while Sondine was not capturing, 19 whose audio had
  expired, and 7 with a damaged chunk.
- Audio sent to the engine: Hex's span plus 500 ms before (the pre-roll) and
  200 ms after (the release tail), as ADR 056 would record it. That is
  2,952 s in total, with a median of 6.7 s per dictation.
- Engine: Parakeet TDT 0.6B v3 F16 (Sondine's own file, cloned with APFS)
  on speech.cpp 0.9.3 `worker`, run with the product's arguments
  (`--device gpu --threads 2`, minimal environment, language left to auto,
  no timestamps or speakers). One worker stayed warm for the whole run, with
  one warm-up request. The audio was sent as 10 s chunks before the timer
  started. The time is from `transcribe` to `end`, which is the release to
  the text, minus the 200 ms tail.
- Pieces at pauses (ADR 056 « Text while speaking »), worked out online on
  the samples:
  - Frames are 20 ms long. The speech level is the running 90th percentile
    of frame energy, and a frame is quiet 15 dB below it.
  - A pause of 300 ms after speech cuts the dictation in the middle of the
    pause. A piece that reaches 8 s cuts at the quietest 100 ms of its last
    3 s.
  - Each piece is transcribed once. The final text is the committed pieces
    plus the last one.
  - Release to text is simulated on one serial worker: a piece starts once
    it is cut and the worker is free. The re-transcriptions every 600 ms for
    the indicator are not included.
  - Also measured: a 500 ms pause, and a 2 s minimum piece. In every
    variant, the last piece is either always transcribed or skipped when it
    holds no speech.
- Agreement: both texts are lowercased, punctuation is removed, apostrophes
  and hyphens split words, and digits become French words (« 14h » →
  « quatorze heures », « 2,5 » → « deux virgule cinq »). Hex's pasted text is
  the reference. WER is the pooled word edit distance divided by Hex's words
  (6,958). Agreement per dictation is 1 − its WER, with 0 as the lowest
  value.

## Results

### All 270 dictations

| Measure                                    | Parakeet, whole file | Pieces, 300 ms pauses | Same, silent last piece skipped | Hex (Cohere, its history) |
| ------------------------------------------ | -------------------: | --------------------: | ------------------------------: | ------------------------: |
| WER against Hex's text                     |                5.9 % |                12.2 % |                          10.8 % |                         — |
| Agreement per dictation, median            |               95.7 % |                88.7 % |                          90.9 % |                         — |
| Agreement per dictation, p10 (worst tenth) |               83.3 % |                66.7 % |                          72.7 % |                         — |
| Word for word with Hex                     |                  109 |                    40 |                              64 |                         — |
| ≥ 90 % agreement                           |                  202 |                   126 |                             147 |                         — |
| Compute after the audio ends, median / p90 |       162 / 644 ms ¹ |          34 / 161 ms² |                      0 / 74 ms² |  356 / 1,622 ms inference |
| Release to text (+ 200 ms tail), median    |              ~360 ms |               ~235 ms |                         ~200 ms |      519 ms (`total_ms`)³ |
| Release to text, p90                       |              ~845 ms |               ~360 ms |                         ~275 ms |     1,786 ms (`total_ms`) |

1. The whole run used 0.032 s of compute per second of audio, on a Mac with a load average of 35 to 166.
2. The pieces column is the simulated time from the end of the audio to the
   final text. The last piece alone took a median of 32 ms (p90 105 ms). It
   holds a median of 0.3 s of audio, and in 255 of 270 dictations it holds
   no speech: Téo stops talking before he lets go of the key.
3. Hex's `total_ms` runs from its end of recording to its text.

### By length (Hex's `audio_ms`)

| Length |   n | Median | Hex words | WER whole | WER pieces | Agreement whole (median) | Agreement pieces (median) | Parakeet whole, median / p90 | Pieces, release, median / p90 | Hex inference, median / p90 | Hex total, median / p90 |
| ------ | --: | -----: | --------: | --------: | ---------: | -----------------------: | ------------------------: | ---------------------------: | ----------------------------: | --------------------------: | ----------------------: |
| < 3 s  |  40 |  2.4 s |       265 |     7.9 % |     20.0 % |                    100 % |                    80.9 % |                  65 / 133 ms |                   34 / 132 ms |                151 / 900 ms |          309 / 1,064 ms |
| 3–8 s  | 110 |  5.2 s |     1,670 |     8.2 % |     13.5 % |                   92.6 % |                    88.7 % |                 121 / 277 ms |                   37 / 133 ms |                264 / 930 ms |          428 / 1,089 ms |
| 8–20 s |  91 | 11.2 s |     2,741 |     4.8 % |     11.6 % |                   97.0 % |                    90.5 % |                 233 / 644 ms |                   30 / 176 ms |              478 / 1,246 ms |          642 / 1,408 ms |
| ≥ 20 s |  29 |   31 s |     2,282 |     5.3 % |     11.2 % |                   95.2 % |                    89.2 % |               676 / 2,647 ms |                   37 / 193 ms |            1,680 / 5,685 ms |        1,862 / 5,855 ms |

The pieces columns use 300 ms pauses with the last piece always
transcribed.

### Agreement per dictation (count of 270)

| Agreement with Hex | Whole | Pieces 300 ms | Pieces 300 ms, silent last skipped |
| ------------------ | ----: | ------------: | ---------------------------------: |
| < 50 %             |     2 |             9 |                                  5 |
| 50–80 %            |    15 |            58 |                                 44 |
| 80–90 %            |    51 |            77 |                                 74 |
| 90–95 %            |    54 |            61 |                                 52 |
| 95–100 %           |    39 |            25 |                                 31 |
| 100 %              |   109 |            40 |                                 64 |

### The pieces, and the variants tried

| Pieces variant                     |    WER | Agreement, median | Pieces (total, < 1 s) | Release, median / p90 | Last piece, median / p90 |
| ---------------------------------- | -----: | ----------------: | --------------------: | --------------------: | -----------------------: |
| 300 ms pause (ADR 056)             | 12.2 % |            88.7 % |           1,250 / 391 |           34 / 161 ms |              32 / 105 ms |
| 300 ms, silent last piece skipped  | 10.8 % |            90.9 % |           1,250 / 391 |             0 / 74 ms |                 0 / 0 ms |
| 500 ms pause                       |  9.9 % |            91.1 % |             889 / 136 |           64 / 207 ms |              57 / 196 ms |
| 500 ms, silent last piece skipped  |  9.1 % |            92.7 % |             889 / 136 |           55 / 196 ms |              50 / 191 ms |
| 300 ms, piece ≥ 2 s                | 10.6 % |            90.2 % |           1,035 / 202 |           52 / 347 ms |              43 / 184 ms |
| 300 ms, ≥ 2 s, silent last skipped |  9.4 % |            92.3 % |           1,035 / 202 |           27 / 210 ms |                0 / 83 ms |

- With 300 ms pauses: 3 pieces per dictation (median), at most 43. Eleven
  cuts were forced by the 8 s limit, and 36 pieces of over 1 s gave no text.
- When the silent last piece is transcribed, Parakeet adds words: 7,277 for
  the pieces against 6,965 for the whole file, or 7,174 once the silent last
  piece is skipped.
- Pieces against Parakeet's own whole-file text: 90 % agreement (pooled) for
  300 ms pauses, and 93.4 % for 500 ms with the silent last piece skipped.

## Reading

- **Parakeet on the whole file agrees with Hex's Cohere text at 95.7 %
  (median) and 5.9 % WER.** 109 of the 270 dictations are word for word the
  same. This matches ADR 020's 95 % on the week of 2026-11-18. Neither
  engine is ground truth: the WER counts disagreements, not errors.
- **Parakeet is faster than Hex's own inference, even on a far busier Mac.**
  The medians are 162 ms against 356 ms, and the p90s 644 ms against
  1,622 ms. With the 200 ms tail, a typical dictation's text is ready about
  0.36 s after the release, where Hex's history says 0.52 s. Only dictations
  of 20 s or more go past 0.6 s (676 ms median); Hex needs 1.9 s for those.
- **Pieces at pauses make the release-to-text time flat (median ≤ 64 ms,
  p90 ≤ 350 ms in every variant), but they cost accuracy.** WER goes from
  5.9 % to 9–12 %, and dictations word for word the same go from 109 to
  40–78. The cuts take context away from Parakeet: short pieces (391 under
  1 s with 300 ms pauses) and pieces that give no text. A longer pause, a
  minimum piece and skipping a silent last piece each help. None of them
  gets back to the whole file.
- For ADR 056, the numbers favour this split: pieces only for the indicator
  while Téo speaks, and the final text from one pass over the whole file at
  the release. That pass takes 65–233 ms (median) up to 20 s of dictation
  on this busy Mac. Pieces could still serve the final text of a very long
  dictation (≥ 20 s), where the whole pass reaches a 0.7 s median and a
  2.6 s p90.
- In 255 of 270 dictations, the last 300 ms pause comes before the release.
  A silent last piece should not be transcribed: it adds words.
