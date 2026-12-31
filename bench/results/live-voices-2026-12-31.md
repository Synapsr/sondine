# Who is speaking, live: Trelis against simpler ways

Can Sondine show each voice's text while a meeting is going on, on a 16 GB
Mac, with Trelis's small multi-speaker model? A study outside the app; step 1
of 3 only (is it good in French?), stopped there.

**The answer: live voices work, but this model is not what makes them work.**
Plain Qwen3-ASR 1.7B, which speech.cpp already runs, given the same live
voices, gets 26.4 % tcpWER on eight meetings; Trelis, at its best, 25.4 %, with
text that is final about twice as late. One point does not pay for a port,
which was not started. Parakeet, the engine of today's live text, is behind
both, at 31.2 %.

## Setup

- Eight SUMM-RE meetings (linagora/SUMM-RE, CC-BY-SA-4.0, revision `47cb4ec`),
  159 min, 31,704 scored words, 3 or 4 voices, the close-talk tracks summed;
  the meetings of ADR 062, 066 and 067. MacBook Air M2, 16 GB, in use by other work.
- `Trelis/streaming-multispeaker-transcription-1`, revision `ac6a420`,
  `bfloat16`, PyTorch 2.16 on Metal, transformers 5.27.1. Its published
  encoder and word times (Space revision `36dd7ba`) run unchanged; its loop
  guard is run as published and loosened (below). `verbatim` mode, French forced. The model does not find voices: it is given
  them by Nemotron-3-Diarization 99M.
- **Live voices**: that diarizer in its `low_latency` mode, which gives a step
  of 0.72 s once it has heard 0.32 s past it. Trelis reads its probabilities
  (transformers, F32), the plain engines its turns (speech.cpp 0.9.3, `Q8_0`).
- **Trelis, live**: Trelis publishes no live loop, so this one is ours. A window is
  cut in the first silence of 0.4 s after 8 s, or at 16 s at the latest, using
  only what the diarizer had given by then, and decoded once.
- **Plain engines, live**: each voice's own turns, those under 0.5 s apart
  joined up to 10 s, each transcribed alone. Two voices at once are heard
  twice. Parakeet TDT 0.6B v3 F16 (what live text runs, ADR 019) and
  Qwen3-ASR 1.7B `Q8_0`.
- MeetEval 0.4.3, tcpWER with a 5 s collar, and cpWER; the bench's French
  normalization. The scorer gives DiCoW's stored `Q8_0` output its published
  17.29 % and 17.10 %. Trelis is scored word by word: its display joins a
  voice's text into turns of up to 115 s, over which MeetEval would spread the
  words evenly (31.3 % instead of 24.4 % on two meetings, a fault of format).
  Scored by word, DiCoW moves by 0.02 pt.

Every figure below that is « live » leaves out compute time and is the final
text only; nothing provisional was measured.

## Eight meetings

| Path                                        | Hears         | tcpWER      | cpWER       | ins / del / sub   |
| ------------------------------------------- | ------------- | ----------- | ----------- | ----------------- |
| DiCoW `Q8_0` (ADR 067, the final pass)      | finished file | **17.29 %** | **17.10 %** | 4.5 / 4.4 / 8.3   |
| Trelis, 8 to 16 s, looser loop guard        | live          | **25.39 %** | **24.65 %** | 5.2 / 7.0 / 13.2  |
| Qwen3-ASR 1.7B, each voice's turns          | live          | **26.40 %** | **25.67 %** | 4.8 / 10.0 / 11.6 |
| Trelis, 8 to 16 s, loop guard as published  | live          | 26.91 %     | 26.08 %     | 5.0 / 9.0 / 12.9  |
| Qwen3-ASR 1.7B, cut where the voice changes | live          | 29.52 %     | 28.99 %     | 2.3 / 18.5 / 8.7  |
| Parakeet, each voice's turns                | live          | 31.18 %     | 30.20 %     | 4.6 / 13.5 / 13.1 |
| Parakeet, cut where the voice changes       | live          | 33.81 %     | 33.19 %     | 3.4 / 19.6 / 10.8 |
| _ADR 062: Qwen3-ASR, cut at voice changes_  | finished file | 30.2 %      |             |                   |
| _ADR 062: Parakeet, cut at voice changes_   | finished file | 33.8 %      |             |                   |

| tcpWER      | Qwen3-ASR, turns | Trelis, looser guard | Parakeet, turns |
| ----------- | ---------------- | -------------------- | --------------- |
| `007a_ECRH` | **29.01 %**      | 29.11 %              | 32.31 %         |
| `012c_EBPZ` | **22.97 %**      | 27.48 %              | 29.41 %         |
| `013c_EAPD` | 28.16 %          | **23.47 %**          | 30.66 %         |
| `024c_EBPH` | 21.89 %          | **17.39 %**          | 26.80 %         |
| `047a_EDRH` | 19.20 %          | **15.26 %**          | 29.71 %         |
| `077c_EBPH` | **29.60 %**      | 32.11 %              | 29.85 %         |
| `093c_EBPZ` | **20.95 %**      | 24.21 %              | 33.42 %         |
| `102a_EBRH` | 34.04 %          | **31.23 %**          | 35.68 %         |

- Trelis is 1.0 point ahead in all, and each wins four meetings, by up to
  4.7 points either way. The bar set before this last run was 2 points, ADR
  018's margin between engines: not met. Trelis is behind on both Zoom
  meetings (suffix `Z`).
- Every voices count is right in 8 of 8 for the three paths by turns.
- **Live voices cost nothing.** On two meetings Parakeet cut at the voices
  gives 33.12 % with the live diarizer and 33.11 % with the one that hears
  30 s ahead.
- Giving each voice its own turns, overlaps included, beats ADR 062's cut by
  3.1 points with Qwen3-ASR and 2.6 with Parakeet.

## Where the adapters help

Words found, by whether someone else speaks over them (half their time or
more):

|                      | Alone (24,641) | Over someone (7,063) |
| -------------------- | -------------- | -------------------- |
| Qwen3-ASR, turns     | **86.5 %**     | 50.3 %               |
| Trelis, looser guard | 84.3 %         | **64.6 %**           |
| Parakeet, turns      | 80.9 %         | 47.3 %               |

Trelis does what it is made for: 14 points more of the overlapped words. It
loses 2 points on ordinary speech, three words in four, which takes back over
half of that gain.

## How long until the text is final

Sound a word waits for, from its end, before its final text can be asked for;
compute comes on top.

| Path                                 | Median     | p90        | tcpWER, two meetings |
| ------------------------------------ | ---------- | ---------- | -------------------- |
| Qwen3-ASR or Parakeet, turns         | 2.6 s      | 6.1–6.2 s  | 25.03 % (Qwen3-ASR)  |
| Trelis, 3 to 8 s (two meetings)      | 3.7–4.1 s  | 6.8–7.1 s  | 25.60 %              |
| Trelis, 8 to 16 s (range by meeting) | 5.3–6.9 s  | 9.8–12.9 s | 24.42 %              |
| Trelis as published, not live        | whole file |            | 23.74 %              |

- Two meetings: `047a_EDRH` and `007a_ECRH`, chosen before any result.
- All Trelis rows here with its published loop guard. With the looser one, 8
  to 16 s gives 23.50 % on these two meetings.
- Being causal costs Trelis 0.7 point.
- Trelis's word times are spread over the voice's active frames, so its waits
  are approximate.

## Its loop guard

Trelis's decode ends a voice's window once a phrase of 1 to 12 tokens has come
three times. French says « oui oui oui »: it fired 68 times in 892
windows, and what the voice said next was lost. Waiting for six repeats, it
fired 8 times, and the eight meetings go from 26.91 to 25.39 % (deletions 9.0
to 7.0 %). Found on the two meetings it hit most, then run on all eight; the
other Trelis figures keep the published guard. The plain
engines have no guard and were not tuned.

## Cost seen on the way

- The live diarizer took 142 and 150 s for meetings of 18 and 20 min on this
  M2 (about 8× real time, load around 5), against 7 to 8 s for the offline mode: some
  13 % of the time, on the GPU, for as long as a meeting lasts, before any text. Not
  timed on a quiet Mac.
- Trelis in PyTorch ran at 2.3 to 3.8× real time. Not a figure for a port.
- Memory and energy were not measured.

## Not done

Steps 2 (port) and 3 (live command, delays with compute, one hour in a row,
recording): the plain engine being within a point, the port has too little to
pay for it. Not measured: provisional text, Trelis's `clean` mode or its own language
detection, another language, a real room's microphone.

## What to do next

If live voices are wanted, build step 3 on **the diarizer in `low_latency`
and Qwen3-ASR by turns**, both in speech.cpp 0.9.3 as shipped: no port, no
new runtime. Parakeet, already loaded for live text, costs 4.8 points more
and would be the cheap first version. What is left to prove is the machine,
not the words: provisional text, the diarizer's share of the GPU on battery
and beside a call, and Qwen3-ASR's 2.2 GB download and 2.4 GB of memory
(ADR 062).

Trelis would be worth looking at again if overlapped speech became the
point, or if a version did better on plain French.

## Reproduce

`apps/bench/src/asr/live-voices/`: `rival.ts` (plain engines), `reference.py`
(Trelis in PyTorch), `score.py`, `compare.py`. Each starts with its usage. No
text leaves them but into the folder they are given, outside the repository.
