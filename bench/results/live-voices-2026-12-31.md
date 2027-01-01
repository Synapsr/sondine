# Who is speaking, live: Trelis, simpler ways, and a prototype

Can Sondine show each voice's text while a meeting is going on, on a 16 GB
Mac? A study outside the app, in two parts: is Trelis's small multi-speaker
model good enough in French to be ported (2026-12-31), then a live prototype
on the engine that won, with its cost (2027-01-01).

**Live voices work, without Trelis and without a port.** speech.cpp's diarizer
and a plain engine, both as shipped, follow a meeting in real time: a word is
on screen about 1.9 s after it is said and final after 4 s, for an hour with
no drift.

- **Trelis is not worth a port**: 25.4 % tcpWER on eight meetings, against
  26.4 % for plain Qwen3-ASR 1.7B on the same live voices.
- **The diarizer costs three times less than feared**: with a step of 1.44 s
  instead of 0.72 s it takes 4 % of the GPU and 0.35 W, not 12 % and 1.06 W, for
  the same accuracy.
- **The text engine is the choice left**: Parakeet, which live text already
  runs, makes the whole 10 % of the GPU and 0.8 W, at 31.5 %, and slips into
  English in 9 % of its turns. Qwen3-ASR gets 26.4 % in French, for 37 % of the
  GPU, 3.9 W, 0.9 GB more memory and a 2.2 GB download.

# Part 1: Trelis against plain engines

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
  M2 (about 8× real time, load around 5), against 7 to 8 s for the offline
  mode. Measured properly, and cut by three, in part 2.
- Trelis in PyTorch ran at 2.3 to 3.8× real time. Not a figure for a port.

Trelis's port was not started: the plain engine being within a point, it had
too little to pay for it. It would be worth looking at again if overlapped
speech became the point, or if a version did better on plain French. Not
tried: its `clean` mode, its own language detection, another language.

# Part 2: the live prototype

`live.cpp`, 500 lines on speech.cpp's C API: one thread hears the sound at
the pace it was said, one runs the diarizer, one reads the turns. A final turn goes
first; between them, the open turn with the most unread sound is read again
once it has 1 s more, its last text as a draft (Qwen3-ASR only). On a whole
meeting its turns and texts are part 1's, 356 of 356.

Same Mac (MacBook Air 15" M2, 16 GB), plugged in, each real-time run started
with the 1-min load under 6; it then ranged from 1.2 to 17.5, other programs' CPU work.
The GPU was idle otherwise: 0.02 to 0.04 W.

## The diarizer's step

Its cost is that of its steps, each of which hears its whole memory again.
Eight meetings, tcpWER, the turns read by each engine:

| Diarizer                                   | Parakeet    | Qwen3-ASR   | Voices right | GPU, relative |
| ------------------------------------------ | ----------- | ----------- | ------------ | ------------- |
| `low_latency` as published (0.72 s)        | 31.18 %     | 26.40 %     | 8 of 8       | 1             |
| Step of 1.44 s                             | 31.41 %     |             | 7 of 8       | 0.51          |
| **Step of 1.44 s, queue of 40 frames**     | **31.46 %** | **26.42 %** | **8 of 8**   | **0.37**      |
| Step of 0.72 s, queue of 40, memory of 100 | 40.24 %     |             | 3 of 8       | 0.36          |

- The memory of the voices must stay whole; the queue need not.
- On the CPU instead of the GPU, as published: 41 s of CPU time for 30 s of sound.
- **Running it only while someone speaks would not help**: the silences a gate could
  skip, past the 2 s it must still hear, are 0.3 to 10 % of these meetings,
  under 2 % in five of the eight.

Everything below uses the third row, unless said.

## What it costs the machine

GPU time is this process's, from the driver; GPU power is the whole chip's,
with nothing else on it. Memory is `phys_footprint`, weights included, without
the sound the prototype kept (below).

| In real time                             | GPU time | GPU power | CPU, one core | Memory | Sound |
| ---------------------------------------- | -------- | --------- | ------------- | ------ | ----- |
| Diarizer alone, as published             | 12.2 %   | 1.06 W    | 1.2 %         | 0.2 GB | 8 min |
| **Diarizer alone, 1.44 s**               | 4.4 %    | 0.35 W    | 1.7 %         | 0.2 GB | 8 min |
| With Parakeet, final texts only          | 6.5 %    | 0.50 W    | 2.6 %         | 1.4 GB | 8 min |
| **With Parakeet, provisional text too**  | 9.5 %    | 0.79 W    | 4.0 %         | 1.4 GB | 1 h   |
| With Qwen3-ASR, final texts only         | 22.3 %   | 2.20 W    | 4.0 %         | 2.3 GB | 8 min |
| **With Qwen3-ASR, provisional text too** | 36.7 %   | 3.85 W    | 5.2 %         | 2.3 GB | 1 h   |
| The same, diarizer as published          | 44.0 %   | 4.46 W    | 5.7 %         | 2.3 GB | 8 min |

The CPU's energy is negligible (0.01 to 0.03 W, `ri_energy_nj`). Over an hour
the GPU takes 3.9 Wh with Qwen3-ASR, some 6 % of this Mac's battery, and
0.8 Wh with Parakeet.

Parakeet's 1.25 GB are already in memory where live text is on (ADR 019), and
the diarizer is already downloaded with DiCoW (ADR 067).

## What one sees

`007a_ECRH` three times in a row, one hour, four voices; from the end of a word as it was
said to the text on screen, compute included, for the words found (over
12,600 each).

| Seconds                                | Median | p90 | p99  | Worst |
| -------------------------------------- | ------ | --- | ---- | ----- |
| Qwen3-ASR, on screen                   | 1.9    | 2.8 | 4.6  | 9.8   |
| Qwen3-ASR, final                       | 4.0    | 7.7 | 11.0 | 12.9  |
| Parakeet, on screen                    | 1.6    | 2.7 | 5.2  | 11.6  |
| Parakeet, final                        | 3.6    | 7.0 | 10.3 | 12.5  |
| _Qwen3-ASR, step of 0.72 s: on screen_ | 1.8    | 2.5 | 3.5  | 5.4   |
| _Qwen3-ASR, step of 0.72 s: final_     | 3.6    | 6.8 | 10.6 | 11.9  |

- The longer step costs 0.1 s on screen and 0.4 s to the final text (the last
  two rows: eight minutes only).
- **Words change**: of those shown before their turn is final, 9 % with Qwen3-ASR and
  18 % with Parakeet are not in the final text.
- **Voices do not**: a turn is shown only once the diarizer has settled whose it is. None
  of the turns shown changed voice or went away. A wrong voice stays wrong:
  0.1 to 0.2 % of the words said alone, 0.6 to 0.8 % of those over someone.
- **The longest wait is the longest turn.** Turns are joined up to 10 s; a
  voice that never pauses is cut at 15 s, at its quietest point. It never came to
  that in the eight meetings (longest 10.9 s), it did in a radio talk.
  Cutting at 6 s in a test lost no word and made no turn overlap. By design
  no word waits more than about 20 s; the worst seen is 12.9.

## Parakeet slips into English

speech.cpp gives it no language to force. English words (« the », « that »,
« yeah »…) are in 9.0 % of its turns on the eight meetings, 13.6 % of those
under 2 s, against 0.2 % for Qwen3-ASR told « French ». Short turns are not the
only cause: cut as in ADR 062, 7.8 %. Counted on some twenty
plain English words, so an order of magnitude.

## One hour in a row

| Pass of the same meeting      | 1       | 2       | 3       |
| ----------------------------- | ------- | ------- | ------- |
| Qwen3-ASR, tcpWER             | 29.04 % | 29.26 % | 28.62 % |
| Qwen3-ASR, final text, median | 4.0 s   | 4.0 s   | 4.0 s   |
| Qwen3-ASR, GPU power          | 3.82 W  | 3.88 W  | 3.86 W  |
| Parakeet, tcpWER              | 33.01 % | 31.50 % | 31.42 % |
| Parakeet, final text, median  | 3.7 s   | 3.6 s   | 3.6 s   |
| Parakeet, GPU power           | 0.78 W  | 0.80 W  | 0.78 W  |

- The four voices keep their numbers through the three passes.
- **Memory**: it rose by 200 MB (Qwen3-ASR) and 227 MB (Parakeet), at most the 230 MB
  of sound the prototype kept for no reason. It now lets go of what no turn
  can ask for, and Qwen3-ASR's run stays at 2.33 GB from the fourth minute to the
  fifteenth, with the same turns and texts as before the change.

## The film

Two and a half minutes of a French round table with four voices, each text at
the second it came out, one film per engine: « Libre à vous ! » of 2026-10-20,
« Au café libre », April and Cause Commune, under CC BY-SA 2.0 or later, the
Free Art License 1.3 or later, or the GFDL 1.3 or later. Kept outside the repository.

## Not measured

- Beside a real call, which uses the GPU too, and on battery.
- A real room's microphone: the sound is the sum of close-talk tracks.
- A meeting of an hour that is not the same one three times; more than four voices.
- The CPU's power from the chip (root only); the GPU's is read through a
  private library (IOReport).
- Power and delays with the audio capture and the rest of Sondine running.

## What to do next

If live voices go into Sondine, start with **the diarizer at 1.44 s and the
Parakeet already running**: nothing to download for a Mac that has DiCoW, 0.35 W and
0.2 GB more than today's live text. The price is known: 31.5 %, and some English. Qwen3-ASR
is the better text, five points ahead and in French; at ten times the diarizer's power, it
belongs behind a choice, on power, on 16 GB and more. The final pass (DiCoW,
17.3 %) replaces either.

Before that, one check decides: the same hour beside a real video call.

## Reproduce

`apps/bench/src/asr/live-voices/`: `rival.ts` (plain engines), `reference.py`
(Trelis in PyTorch), `score.py`, `compare.py`; then `live.cpp` (the prototype),
`delays.py`, `power.c` and `show.ts` (the film). Each starts with its usage. No
text leaves them but into the folder they are given, outside the repository.
