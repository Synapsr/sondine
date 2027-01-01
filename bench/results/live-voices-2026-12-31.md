# Who is speaking, live: Trelis, a prototype, and a better light engine

Can Sondine show each voice's text while a meeting is going on, on a 16 GB
Mac? A study outside the app, in three parts: is Trelis's small multi-speaker
model good enough in French to be ported (2026-12-31), then a live prototype
on the engine that won, with its cost, then the newer light engines that could
replace Parakeet v3 (2027-01-01).

**Live voices work, without Trelis and without a port.** speech.cpp's diarizer
and a plain engine, both as shipped, follow a meeting in real time: a word is
on screen about 1.9 s after it is said and final after 4 s, for an hour with
no drift.

- **Trelis is not worth a port**: 25.4 % tcpWER on eight meetings, against
  26.4 % for plain Qwen3-ASR 1.7B on the same live voices.
- **The diarizer costs three times less than feared**: with a step of 1.44 s
  instead of 0.72 s it takes 4 % of the GPU and 0.35 W, not 12 % and 1.06 W, for
  the same accuracy.
- **Parakeet Ultra should replace Parakeet v3**: 26.3 % instead of 31.5 %, for
  the same 0.7 W and 1.4 GB, in the same speech.cpp worker, by changing one
  file. It slips into English in 2.4 % of its turns instead of 9 %. That is
  Qwen3-ASR's accuracy (26.4 %) at a fifth of its power.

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

`live.cpp`, some 500 lines on speech.cpp's C API: one thread hears the sound at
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
« yeah »…) are in 9.0 % of its turns on the eight meetings, 12.6 % of those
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
light engine live text already runs**: 0.35 W and 0.2 GB more than today. With
Parakeet Ultra in place of v3 (part 3), Qwen3-ASR has no accuracy left to sell
for its power. The final pass (DiCoW, 17.3 %) replaces the live text.

Before that, one check decides: the same hour beside a real video call.

# Part 3: a newer light engine

Same Mac, same live loop, same voices (1.44 s, queue of 40): only the model
that reads the turns changes. The bar: 2 points better than v3, or no more
English at no worse accuracy, without costing clearly more than v3.

| Engine                         | Model, as run                    | Runtime              | Size    | License    |
| ------------------------------ | -------------------------------- | -------------------- | ------- | ---------- |
| Parakeet v3 (today's)          | F16                              | speech.cpp 0.9.3     | 1.26 GB | CC-BY-4.0  |
| **Parakeet Ultra** (Moondream) | F16, converted here              | speech.cpp 0.9.3     | 1.26 GB | CC-BY-4.0  |
| Cohere Transcribe 2 Nano       | Q8_0, told « French »            | transcribe.cpp 0.6.0 | 528 MB  | Apache-2.0 |
| GigaAM Multilingual v2         | Q8_0, e2e RNN-T, told « French » | transcribe.cpp 0.6.0 | 828 MB  | MIT        |
| Qwen3-ASR 1.7B                 | Q8_0, told « French »            | speech.cpp 0.9.3     | 2.18 GB | Apache-2.0 |

transcribe.cpp is the build Sondine pins (`5c01a04`), unchanged.

## Ultra in speech.cpp: one file

speech.cpp's converter reads only NeMo's `.nemo`, a pickle, and none of the
GGUF of Ultra found on Hugging Face is in its format (2027-01-01). Ultra is v3 trained further, so `ultra.py` takes speech.cpp's v3
file and puts the weights of Moondream's safetensors in place of v3's, with the
converter's own transformations. 649 weights replaced; the median cosine with v3's
is 1.000, the lowest 0.954. Ultra's voice activity head is left out. The file is now
published (see « The answer »).

Check: on four minutes, its texts are those of the published GGUF in
transcribe.cpp for 79 turns of 84. So v3 needs no control there.

## Accuracy

Eight SUMM-RE meetings, 3,594 turns, the same for every engine:

| Engine             | tcpWER      | cpWER       | Found alone | Found over someone | Invented, alone / over |
| ------------------ | ----------- | ----------- | ----------- | ------------------ | ---------------------- |
| Parakeet v3        | 31.46 %     | 30.59 %     | 80.7 %      | 47.1 %             | 2.5 / 2.0              |
| **Parakeet Ultra** | **26.27 %** | **25.48 %** | 86.7 %      | 52.9 %             | 2.3 / 2.8              |
| Nano               | 26.64 %     | 25.96 %     | 88.1 %      | 55.8 %             | 2.7 / 4.5              |
| GigaAM v2          | 25.25 %     | 24.52 %     | 85.7 %      | 54.2 %             | 1.9 / 1.8              |
| Qwen3-ASR          | 26.42 %     | 25.70 %     | 86.5 %      | 50.1 %             | 1.8 / 2.7              |

Invented words are per 100 words said. All three beat v3 on each of the eight
meetings, by 2.1 to 11.4 points.

**Has a model learned these meetings?** SUMM-RE is public, and Ultra's card does
not say what it was trained on. So a second test on sound newer than all five:
the whole « Libre à vous ! » of 2026-12-15 (90 min), against the transcript April
publishes. That text is written to be read, without hesitations or the songs, so the
rates are high and only rank:

| Engine             | WER, radio show | Turns with English |
| ------------------ | --------------- | ------------------ |
| Parakeet v3        | 45.8 %          | 11.2 %             |
| **Parakeet Ultra** | 37.0 %          | 0.4 %              |
| Nano               | 40.6 %          | 0.0 %              |
| GigaAM v2          | 36.4 %          | 0.1 %              |
| Qwen3-ASR          | 39.9 %          | 0.1 %              |

Ultra's lead holds: 8.8 points.

## What one reads

On the eight meetings (`slips.py`):

| Engine         | Turns with English: all, under 2 s, longer | Turns left empty | Ends with a mark | Starts with a capital | Commas per 100 words |
| -------------- | ------------------------------------------ | ---------------- | ---------------- | --------------------- | -------------------- |
| Parakeet v3    | 9.0 %, 12.6 %, 4.1 %                       | 268              | 84 %             | 90 %                  | 5.9                  |
| Parakeet Ultra | 2.4 %, 3.9 %, 0.3 %                        | 174              | 90 %             | 88 %                  | 8.6                  |
| Nano           | 0.3 %, 0.3 %, 0.3 %                        | 7                | 94 %             | 95 %                  | 10.5                 |
| GigaAM v2      | 2.3 %, 3.6 %, 0.3 %                        | 203              | 90 %             | 100 %                 | 12.9                 |
| Qwen3-ASR      | 0.2 %, 0.2 %, 0.2 %                        | 1                | 36 %             | 26 %                  | 2.9                  |

The last three columns count the turns of five words or more.

- **Ultra does not end the slips, it makes them rare**: what is left is mostly
  « yeah » for « ouais », and four turns in 3,594 that are English sentences, against
  twenty. v3 can also turn a whole passage into English: the radio clip read in
  one go comes out as « And the fact that eight years after we want… », and in
  French with Ultra.
- **GigaAM writes « yeah » too**, although told « French ».
- **Nano on short turns** (1,386 under 1 s): 14 words per 100 turns more than
  were said, against 10 for v3 and 8 for Ultra, and 3 sentences out of nothing, against 2
  and 2. On digital silence it always writes: « Voilà. » for 0.5 s, « C'est
  un peu compliqué. » for 1 s, a repeated sentence for 10 s. The three
  others tried on it (v3, Ultra, GigaAM) write nothing. The diarizer is what protects it here; live text has the
  VAD only.
- **Ultra writes « ⁇ » for a guillemet**, which its tokenizer does not have: one
  turn in 3,594 and one in 979 on the radio. To be removed from the text.

## Cost and delays

`007a_ECRH`, 8 minutes in real time, provisional text on, v3 run again the same
evening. The 1-min load was under 6 at each start; it then stayed between 2 and 5,
but went up to 15 during Ultra's run, other programs' CPU work.

| With the diarizer  | GPU time | GPU power | CPU, one core | Memory                 | On screen, median / p90 / worst | Final, median / p90 / worst | Words changed |
| ------------------ | -------- | --------- | ------------- | ---------------------- | ------------------------------- | --------------------------- | ------------- |
| Parakeet v3        | 9.4 %    | 0.73 W    | 4.1 %         | 1.4 GB                 | 1.6 / 2.6 / 9.0 s               | 3.6 / 6.7 / 12.1 s          | 14 %          |
| **Parakeet Ultra** | 9.5 %    | 0.74 W    | 3.4 %         | 1.4 GB                 | 1.5 / 2.5 / 6.6 s               | 3.6 / 6.6 / 12.0 s          | 11 %          |
| Nano               | 10.2 %   | 0.84 W    | 5.0 %         | 0.2 GB + 0.5 GB mapped | 1.5 / 2.4 / 4.9 s               | 3.6 / 6.6 / 12.1 s          | 9 %           |
| GigaAM v2          | 10.0 %   | 0.89 W    | 11.8 %        | 0.2 GB + 0.8 GB mapped | 1.6 / 2.6 / 6.6 s               | 3.5 / 6.7 / 12.1 s          | 8 %           |

transcribe.cpp maps its weights from the file, so they are in the page cache and
not in the process's footprint (as in ADR 056). GigaAM's decoder runs on the CPU: 0.2 W more there.

## What the app needs beyond the text

Read in `live-transcriber.ts`, `analysis-layer.ts`, `echo.ts` and the two workers.
Live text asks for token times, sends no language and no vocabulary, and shares
one worker with the dictations, each waiting its turn. Token times serve the
removal of the echo, which without them spreads the words evenly over the segment.

| Engine         | Times                                               | Language                               | Worker                                             | v3's 25 languages |
| -------------- | --------------------------------------------------- | -------------------------------------- | -------------------------------------------------- | ----------------- |
| Parakeet Ultra | tokens, same format as v3                           | hears it, like v3                      | the same one; the dictations change engine with it | all               |
| Nano           | words, 10 ms                                        | hears it, or told                      | transcribe.cpp's, to share with live text          | 9                 |
| GigaAM v2      | tokens, which our worker drops: it reads words only | told, or its default; never says which | transcribe.cpp's, to share with live text          | 10                |

- **Vocabulary**: none of them takes it at the recognition, v3 neither; the dictations
  apply it to the text. Of the three GGUF in the pinned transcribe.cpp, only Ultra's takes words.
- With Nano or GigaAM, a second worker runs beside Parakeet's, unless the dictations
  leave Parakeet too.

## The answer

**Yes: Parakeet Ultra.** 5.2 points better than v3 at the same power and memory, in the same
worker, with the same times and the same languages. Its card gives it ahead of v3 in
each of the 25 (FLEURS, its authors' measure).

- **GigaAM v2** is 1 point better still and passes the bar, but needs the
  other worker, a word-time change, a language setting, and loses 15 languages.
- **Nano** passes too, and is the lightest in memory, but it writes on silence, and
  loses 16 languages.

Before the swap:

1. **The file**: done. Sondine publishes the converted file, with credit to
   NVIDIA and Moondream (CC-BY-4.0):
   [`Synapsr/parakeet-ultra-speech-cpp-gguf`](https://huggingface.co/Synapsr/parakeet-ultra-speech-cpp-gguf)
   at `8315d4861cda6b1f791f069ece03e4cc7c03d983`, byte for byte the one measured here.
2. **The dictations**, which share the model: ADR 056's bench again with Ultra.
3. « ⁇ » removed from the text.

Not measured: languages other than French, a whole hour with Ultra, a real
microphone, beside a video call. Parakeet Redux and Fluid Speech Pro were left out.

## Reproduce

`apps/bench/src/asr/live-voices/`: `rival.ts` (plain engines), `reference.py`
(Trelis in PyTorch), `score.py`, `compare.py`; then `live.cpp` (the prototype),
`delays.py`, `power.c` and `show.ts` (the film); then `ultra.py` (Ultra's file
for speech.cpp), `slips.py` (English, empty turns, punctuation) and `radio.py`
(the show against its transcript). Each starts with its usage. No text leaves
them but into the folder they are given, outside the repository.

Part 3's models, by revision and sha256:

- `moondream/parakeet-ultra@73175eb`, `model.safetensors`, `c9608f36…`; the file
  `ultra.py` makes of it, `100a8db3…`
- `handy-computer/parakeet-ultra-gguf@a1539be`, F16, `cd97f94f…`
- `handy-computer/cohere-transcribe-2.0-nano-gguf@e964315`, Q8_0, `2afb16bc…`
- `handy-computer/gigaam-multilingual-v2-e2e-rnnt-gguf@9004988`, Q8_0, `7918692c…`
