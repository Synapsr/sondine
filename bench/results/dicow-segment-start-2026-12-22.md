# DiCoW's segment start on the eight meetings (2026-12-22)

ADR 067's native DiCoW, measured again on the eight SUMM-RE test meetings
after the segment-start bound (`dicow_segment_start`, `ec5cd71`): a segment
starts no earlier than the first turn of its voice it overlaps. Three
variants come out of one model pass, so they differ only in where each
segment starts:

- **none:** the segment starts where the model put it (`<|0.00|>` for a voice
  that enters mid-window), as before `ec5cd71`;
- **bound:** the worker's start, `ec5cd71`;
- **anchor:** the bound, then no earlier than the first token's DTW anchor
  less half the gap to the second's: `max(bound, a0 − (a1 − a0) / 2)`,
  clamped to the segment.

Speed is not measured here: the Mac was in use and the run was under
`nice -n 19`.

## Setup

- Host: MacBook M2, 16 GB, macOS 27.2.1, with other apps running.
- SUMM-RE test split at `47cb4ec3`, eight meetings, 2 h 38 min.
- Diarizer: speech.cpp 0.9.3 `speech diarize`, Nemotron-3-Diarization 99M
  Q8_0. It runs once per meeting, and the turns serve both quantizations.
- Worker: `sondine-dicow-worker` at `ec5cd71` (whisper.cpp 1.8.3 and its
  patch, unchanged since `7211017`). The bench copy adds only extra
  per-segment fields: the raw start, the anchored start and the words of
  each variant.
- Weights: `Synapsr/dicow-v3.3-large-ggml` at `cde2c7a0`, `Q8_0` and
  `Q5_0`.
- Scoring: fr-norm, MeetEval 0.4.3 (tcpWER with a 5 s collar, cpWER).
- Word times: the error of each matched word's start against the reference,
  matched by kaldialign within the same voice. The first word is each
  hypothesis segment's first matched word.

## Results

| Variant       | tcpWER, segment | tcpWER, word | cpWER   | WER     |
| ------------- | --------------- | ------------ | ------- | ------- |
| `Q8_0` none   | 17.29 %         | 17.37 %      | 17.10 % | 20.99 % |
| `Q8_0` bound  | 17.29 %         | 17.37 %      | 17.10 % | 20.99 % |
| `Q8_0` anchor | 17.29 %         | 17.37 %      | 17.10 % | 20.96 % |
| `Q5_0` none   | 17.55 %         | 17.62 %      | 17.35 % | 21.28 % |
| `Q5_0` bound  | 17.55 %         | 17.62 %      | 17.35 % | 21.28 % |
| `Q5_0` anchor | 17.55 %         | 17.62 %      | 17.35 % | 21.26 % |

All words:

| Variant       | Median | p90    | Bias  | > 0.25 s | > 2 s  | > 5 s  |
| ------------- | ------ | ------ | ----- | -------- | ------ | ------ |
| `Q8_0` none   | 30 ms  | 185 ms | −3 ms | 6.9 %    | 0.23 % | 0.04 % |
| `Q8_0` bound  | 30 ms  | 185 ms | −3 ms | 6.9 %    | 0.23 % | 0.04 % |
| `Q8_0` anchor | 30 ms  | 185 ms | −3 ms | 6.9 %    | 0.23 % | 0.04 % |
| `Q5_0` none   | 30 ms  | 184 ms | −4 ms | 6.8 %    | 0.20 % | 0.03 % |
| `Q5_0` bound  | 30 ms  | 183 ms | −3 ms | 6.8 %    | 0.20 % | 0.03 % |
| `Q5_0` anchor | 30 ms  | 183 ms | −3 ms | 6.8 %    | 0.20 % | 0.03 % |

Each segment's first word (2,637 matched in `Q8_0`, 2,600 in `Q5_0`):

| Variant       | Median | p90    | > 0.25 s | > 2 s  | > 5 s  |
| ------------- | ------ | ------ | -------- | ------ | ------ |
| `Q8_0` none   | 45 ms  | 400 ms | 16.2 %   | 0.99 % | 0.19 % |
| `Q8_0` bound  | 45 ms  | 395 ms | 16.0 %   | 0.99 % | 0.19 % |
| `Q8_0` anchor | 45 ms  | 395 ms | 16.0 %   | 0.99 % | 0.19 % |
| `Q5_0` none   | 45 ms  | 400 ms | 16.0 %   | 0.92 % | 0.23 % |
| `Q5_0` bound  | 45 ms  | 398 ms | 15.9 %   | 0.92 % | 0.23 % |
| `Q5_0` anchor | 45 ms  | 395 ms | 15.8 %   | 0.92 % | 0.23 % |

The bound moved 553 of 4,148 segments in `Q8_0` and 610 of 4,151 in `Q5_0`.
The median shift is 10 ms and the largest 0.85 s. The anchor moved 251 and
252 segments further. Every variant found the right number of voices in all
eight meetings.

Loop guard: in each quantization, 2 windows were decoded again and none was
cut. Out of 1,167 (`Q8_0`) and 1,171 (`Q5_0`) windows, 177 and 178 had no
target voice and were skipped.

## Reading

- **none** gives back ADR 067's figures, 17.29 % and 17.55 %: the worker
  writes the same text as before the bound.
- **The bound** changes no error rate. It takes 2 to 5 ms off the first
  word's p90 and up to 0.2 pt off first words over 0.25 s. On these
  meetings, the model's `<|0.00|>` for a voice entering mid-window is rare
  and short (0.85 s at most). The bound stays for the case the signed run
  found, where a segment opened 6 s before its voice.
- **The anchor**, compared with the bound, gains at most 0.1 pt of first
  words over 0.25 s and 0.03 pt of WER, which is noise. It is not proposed:
  it would add one more rule to the worker for no measured gain.

The outputs, turns and references stay outside the repository; their paths
are in `/Volumes/T7/Mac-dev/tmp/dicow-eval/README.md` on the maintainer's
disk.
