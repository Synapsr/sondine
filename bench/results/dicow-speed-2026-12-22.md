# DiCoW native: where the time goes, and a faster worker

The same words, voices and times as the worker of ADR 067 (`ec5cd71`), in about
30 % less time and slightly less memory. No weight, no decoding rule and no
text changed.

## Conditions

- runner-mac-01 (M2, 16 GB), macOS 27.2, whisper.cpp 1.8.3 and Sondine's patch.
- **Speed:** `007a_ECRH` of SUMM-RE, 240 to 540 s, four voices, the diarizer's
  own turns. Before and after alternated, three times each: this Mac slows by
  about 13 % once warm, so two blocks one after the other would lie.
- **Identity:** every segment (voice, start, end, text) and every word (start,
  end, text) compared exactly.
- **Memory:** the median of the system's wired pages while it decodes, minus
  their median in the 8 s before the worker starts; two minutes of AMI's
  EN2002a, three alternated runs. `/usr/bin/time -l` misses the pages only the
  GPU writes, so it flatters a worker that leaves its buffers unwritten.

## Results

| 5 min, four voices, quiet Mac (load 1 to 3) | Before  | Two voices at once | And the Metal kernels |
| ------------------------------------------- | ------- | ------------------ | --------------------- |
| `Q8_0`                                      | 126.0 s | 105.0 s            | **85.3 s** (−32 %)    |
| `Q5_0`                                      | 121.1 s | 112.3 s            | **85.9 s** (−29 %)    |
| Whole `007a_ECRH` (20 min), `Q8_0`, one run | 498 s   | 407 s              | **342 s** (−31 %)     |

The middle column was measured in an earlier series, whose « before » was
127.7 s and 121.1 s. The last column is the kernels before the guards
described below were added.

The committed worker, guards included, was measured in three more series, but
never on a quiet Mac: other work shared the GPU, a user's rendering in the
first two. Seconds are worth nothing there (the worker before took from 128 s to
289 s), and the ratios spread:

| Pairs on a busy Mac | First series    | Second series   | Third series    | Median of nine |
| ------------------- | --------------- | --------------- | --------------- | -------------- |
| `Q8_0`              | −40, −34, −29 % | −14, −18, −32 % | −8, −65, −20 %  | −29 %          |
| `Q5_0`              | −33, −28, −24 % | −20, −36, −18 % | −29, −45, −34 % | −29 %          |

| Wired memory | Before  | Now     | `time -l`, before | `time -l`, now |
| ------------ | ------- | ------- | ----------------- | -------------- |
| `Q8_0`       | 2.93 GB | 2.75 GB | 2.19 GB           | 1.84 GB        |
| `Q5_0`       | 2.36 GB | 2.19 GB | 1.58 GB           | 1.24 GB        |

Two minutes of sound; a longer recording takes more, about 0.85 GB per hour
by `time -l`.

**Identical, segment for segment and word for word,** with the committed worker:
the five minutes in both formats at every run, the whole `007a_ECRH` in `Q8_0`
(555 segments, 5,659 words), and AMI's EN2002a (36 min, English) in `Q8_0`
(1,324 and 7,622) and `Q5_0` (1,310 and 7,606).

## Where the time went

Seconds of GPU work on the five minutes, `Q5_0`, with two voices at once and
before the kernels (113 s in all):

| Stage                                     | Time   |
| ----------------------------------------- | ------ |
| Encoder                                   | 56.4 s |
| Decoder steps, two voices (1,037 × 33 ms) | 34.5 s |
| Cross-attention's keys and values         | 10.5 s |
| Decoder steps, one voice (294 × 19 ms)    | 5.6 s  |
| Word times (DTW)                          | 3.4 s  |
| Prompts                                   | 1.5 s  |

Before, `Q8_0` spent about 52 s in the encoder, 57 s in decoder steps, 10 s on
keys and values and 6 s on word times.

## What changed

1. **Two voices at once.** The one-token steps of two voices run as one graph.
   They meet at a barrier that waits for every voice, never for a clock, so a
   run gives the same batches, and the same text, every time.
2. **Word times.** The DTW pass runs in even batches of at most 64 tokens and
   stops at the last alignment head.
3. **Memory.** The request's sound is freed after the spectrogram.
4. **Metal kernels** in the patch: matrix products by 64 × 64 blocks for `Q5_0`
   and `Q8_0`; the encoder's activations as F16, which the kernels already
   read as half; cross-attention, FDDT and the encoder's bias, GELU and cast
   each as one kernel; one read of `Q5_0`'s weights for two voices.
5. **Guards.** A fused kernel reads its sources while it writes, and ggml's
   allocator does not know: the fusion is refused when its destination
   overlaps a source other than exactly in place. None was refused on the
   30 s clip checked (9,607 checks). A GPU without Metal's matrix kernels
   keeps F32 activations: it has no kernel for the others.

## Tried, without gain

- Three voices at once: 3 % faster again, but more memory than the worker
  before. Two stay the default.
- One read of the weights for two voices in `Q8_0`: no net gain.
- An attention kernel of our own for the encoder: 47 to 51 % slower, and 46
  segments changed.
- Letting Metal contract multiply-adds in the fused kernels: 15 word times
  moved by 10 ms. Those kernels compile without it.

## Not known

- **Another chip.** All of this is one M2. The guards fall back when a GPU
  lacks a kernel, but neither the gain nor the exact identity is measured on
  an M1, M3, M4 or M5.
- **M5's tensor API.** Not turned on: the kernels compile with it, but ggml's
  loader and probe would have to change too, and no M5 was there to check.
- **A real 8 GB Mac.** GitHub's 7.5 GB virtual machine took a 30 s clip in
  `Q5_0` without swapping, before the kernels. On its processor the pass
  finished; on its virtual GPU, which has no matrix kernels, it was cut at
  5 min. That says the memory held on a bare machine, nothing on speed, on
  long meetings, or beside other apps.
