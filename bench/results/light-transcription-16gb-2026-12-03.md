# The light transcription on a 16 GB Mac (2026-12-03)

ADR 062's light pass, measured on a real 16 GB Mac: speech.cpp's Sortformer,
then Qwen3-ASR 1.7B on the speech regions cut at voice changes. The text's
quality is the one of `diarization-coreml-2026-12-03.md` (30.2 % tcpWER);
this run measures only time and memory.

## Setup

- Host: runner-mac-01, MacBook M2, 16 GB, macOS 27.2.1, in use by other
  apps, which were left alone. Sondine was not installed: the pass ran
  without Sondine beside it.
- The same eight SUMM-RE meetings, 2 h 38 min, copied there with the pieces
  of the Sortformer split (`qwen3-asr-1.7b-split-sortformer-offline`), then
  deleted. speech.cpp 0.9.3, Nemotron-3-Diarization 99M Q8_0, Silero VAD
  6.2, Qwen3-ASR 1.7B Q8_0.
- Each step under `nice -n 19`, timed and its peak footprint read by
  `/usr/bin/time -l`; load, swap, available memory (`vm_stat`) and
  pressure level read before each step.
- Load during the run: 1 min 7.7 to 14.2 at each step's start, 18.8 at
  most; 5 min 8.6 to 11.1; 15 min 8.7 to 9.7. Four processes held a core
  each the whole time (Hermes Helper and its renderer, Grok Bot Helper's
  renderer, Codex Aperitif and its renderer, a Chrome renderer). Times are
  a lower bound; memory is not affected.

## Results

| Step                          | Wall     | RTFx   | Peak footprint |
| ----------------------------- | -------- | ------ | -------------- |
| Sortformer (diarize)          | 1.6 min  | 101.5× | 0.59 GB        |
| Silero VAD (speech.cpp)       | 0.7 min  | 222.7× | 0.46 GB        |
| Qwen3-ASR on the split pieces | 34.9 min | 4.5×   | 2.34 GB        |
| The three in a row            | 37.1 min | 4.3×   | 2.34 GB        |

- Swap: 3,447 MB used before, 3,439 MB after; no growth.
- Available memory (`vm_stat`) before each step: 6.4 to 8.4 GB.
- Memory pressure level: 1 (normal) before every step.
- Per meeting, Qwen3-ASR took 3.5 to 5.4 min for 18 to 21 min of audio.

In the app, Silero's regions come from the helper, which runs anyway: the
light pass is the Sortformer and Qwen3-ASR steps, about 4.3× real time, so
some 14 min per hour of conversation on this Mac under this load.

## The app's cycle (M5, after ADR 062's review)

The engine as the app runs it: a load, then two requests in a row
(`047a_EDRH`, `093c_EBPZ`, 37 min), Qwen3-ASR's worker stopped before each
diarization. Every child process of the engine sampled together every
200 ms. MacBook Air M5, 32 GB, load 5.9 (1 min) at the start, Sondine
running.

| Measure                              | Value   |
| ------------------------------------ | ------- |
| Peak, every child process summed     | 2.41 GB |
| Peak of the diarizer                 | 0.60 GB |
| Peak of Qwen3-ASR's worker           | 2.40 GB |
| Samples with both processes alive    | 0       |
| Real time, the cycle (load included) | 7.7×    |
