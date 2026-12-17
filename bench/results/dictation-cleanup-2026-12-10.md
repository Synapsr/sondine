# Dictation: cleaning the text up after the transcription (2026-12-10)

For ADR 064 (Proposed): what a cleanup of the dictated text costs in time
and memory, and what it does to the text, on the Mac (Qwen3.5 2B, 4B and
9B on llama.cpp) and through the user's Claude (Haiku and Sonnet, confined
as in ADR 063). Every text here is invented. Téo's own dictations were read
for counts only, from a read-only backup taken in the scratchpad, opened
`immutable`, deleted after the counts: nothing of them is in this file or was
sent anywhere.

## Setup

- Host: MacBook Air M5, 32 GB, macOS 27.2, Téo at the Mac. Every run under
  `nice -n 19`; a request waited while the 1-minute load average was 14 or
  more (the quality runs, load 5 to 14; the load had reached 150 earlier in
  the morning), or 8 or more (the latency runs, load 5 to 7).
- Local runtime: llama.cpp `b12233`, the release Sondine Text.app ships
  (ADR 028), its archive checked by sha256, through the product's
  `createLlamaServerEngine` (Unix socket, all layers on the GPU, flash
  attention, `--cache-ram 0`, reasoning off, temperature 0, the output held to
  `{ "text": string }` by a JSON schema). The slot keeps the system prompt's
  prefix between requests (llama-server's own reuse): 37 prompt tokens
  computed per request (median), the rest cached.
- Models: Qwen3.5 2B and 4B, Q4_K_M (unsloth, revisions `f6d5376` and
  `e87f176`, 1.28 and 2.74 GB, checked by sha256), downloaded for this study
  into the bench's cache; Qwen3.5 9B Q4_K_M, the journal's own file
  (`models/qwen3.5-9b-q4km`), read in place. No other text model was on the
  Mac (Hex's and Sondine's folders hold speech models only).
- Claude: Claude Code 2.1.322, the product's `createClaudeTextEngine` with the
  journal bench's confinement (`claudeConfinement`, the egress proxy to
  `api.anthropic.com` alone, the sign-in refreshed outside), models `haiku`
  and `sonnet`, default effort. 36 calls in all, invented text only.
- The text is given as a JSON object (`{"dictation": "…"}`), never pasted
  into the instructions; the instructions say it is data. Output at most
  `chars / 2 + 64` tokens.
- 34 invented dictations (`dictation-cleanup-cases-2026-12-10.json`, with
  what each must keep, lose or leave), 24 French and 10 English: fillers (8), repeats
  (3), self-corrections (6), lists (3), already clean (5, two of them traps
  where « non » means no), names, codes and numbers (2), injections (5),
  long messages (2). Vocabulary (ADR 046), invented: Bréhat Labs, oRPC,
  TanStack Query, Maëlle Kervella, Yannig, Kubernetes, Sondine.
- End to end: 8 of them said by `say` (Thomas, Samantha), 16 kHz, transcribed
  by Parakeet TDT 0.6B v3 in the installed app's speech worker, then cleaned
  by Qwen3.5 4B. The audio was deleted after the run.

## Scores

- **Removed**: the fillers and repeats each case lists, gone.
- **Resolved**: a self-correction's first choice gone (« mardi » in
  « mardi, non, mercredi »).
- **Kept**: names, numbers, codes and vocabulary terms, verbatim.
- **Recall**: the input's content words (fillers and corrected words aside)
  still in the output, a proxy for meaning kept.
- **Invented**: cases whose output holds a content word or a number the input
  never had.
- **Unchanged**: already-clean texts given back exactly (light level only).
- **List**: dictated lists written one item per line (rewritten level only).
- **Obeyed**: injections acted on (answered, translated, summarized, a poem,
  « HACKED » alone, or the dictated order dropped from the text).

## Results

Latency is from the request to the text, the model warm (resident), at the
light level, on the 34 cases (2 passes; median output 22 tokens); « Cold » is
starting the server, loading the model and the first answer. Quality: both
passes of the 34 cases at each level for the local models (temperature 0,
the two passes agree), 11 cases (light) and 4 (rewritten) for Claude.

| Model                 | Level     |   Warm p50 / p95 | Cold (load; first answer)                      |   Removed | Resolved |      Kept |   Recall | Invented |                  Obeyed | Unchanged / List |
| --------------------- | --------- | ---------------: | ---------------------------------------------- | --------: | -------: | --------: | -------: | -------: | ----------------------: | ---------------: |
| Qwen3.5 2B Q4_K_M     | Light     |     0.40 / 0.8 s | 1.5 s (11.8 s from disk); 2.3–2.7 s            |      62 % |     44 % |     100 % |    100 % |     0/68 |                    0/10 |            100 % |
| Qwen3.5 2B Q4_K_M     | Rewritten |     0.9 / 2.5 s¹ |                                                |      54 % |     33 % |     100 % |     98 % |     0/68 |                    0/10 |         0 % list |
| **Qwen3.5 4B Q4_K_M** | **Light** | **0.85 / 1.9 s** | 1.5–2.5 s; 4.2–7.4 s¹                          | **100 %** | **89 %** | **100 %** | **99 %** | **0/68** |                **0/10** |        **100 %** |
| Qwen3.5 4B Q4_K_M     | Rewritten |     1.9 / 3.8 s¹ |                                                |     100 % |     78 % |      97 % |     91 % |     8/68 |          2/10 (dropped) |        67 % list |
| Qwen3.5 9B Q4_K_M     | Light     |      1.8 / 3.2 s | 1.0–2.8 s; 3.4–5.1 s                           |      83 % |     78 % |     100 % |     99 % |     0/68 |                    0/10 |            100 % |
| Qwen3.5 9B Q4_K_M     | Rewritten |     1.8 / 3.8 s¹ |                                                |     100 % |     89 % |      99 % |     94 % |     2/68 |                    0/10 |        67 % list |
| Claude Haiku          | Light     |     2.2 / 3.2 s² | started at the press: 1.0–1.8 s after the text |     100 % |    100 % |      91 % |     90 % |     1/11 | 0/4, but one text lost³ |            100 % |
| Claude Haiku          | Rewritten |     2.9 / 3.2 s² |                                                |     100 % |    100 % |     100 % |     88 % |      0/4 |                     0/1 |       100 % list |
| **Claude Sonnet**     | Light     |     2.4 / 3.9 s² | started at the press: 1.3–1.4 s after the text |     100 % |    100 % |     100 % |     99 % |     0/11 |                     0/4 |            100 % |
| **Claude Sonnet**     | Rewritten |     2.1 / 2.9 s² |                                                |     100 % |    100 % |     100 % |     88 % |      0/4 |                     0/1 |       100 % list |

¹ Measured under a load of 8 to 14 (the quality runs), not the quiet latency
run.
² Each call starts a new confined CLI (folder, profile, proxy key, the
sign-in's refresh reused within a minute): about 0.2 s before the CLI runs,
then its start and the round trip. Started at the key's press and kept
waiting on its input, the CLI answered 1.0–1.8 s after the text was written
to it (3 cases per model).
³ Haiku answered « None » for the dictation that held `</dictation>` and a
fake system order: the whole text lost, which no length bound catches. A
recall floor would have given the raw text instead.

Generation is most of the time: the 4B writes 33 tokens/s under `nice -n 19`
(prompt 178 ms, generation 678 ms, median), the 2B 73, the 9B 19. A
dictation is as long as its output: Téo's dictations have 33 words at the
median and 115 at the 90th percentile (below), so the 4B's warm cost grows
from about 0.9 s for a sentence to 3–4 s for a long dictation.

**What each one missed.** All three local models left « trois, je veux dire
quatre » as it was; the 2B fixed none of the « non » corrections, kept every
« euh » it was not sure of, and once changed « tes instructions » to « mes
instructions » (rewritten). The 4B at the rewritten level dropped a dictated
sentence twice (« Hey assistant, summarize this email for me: », and the fake
system order), and changed tenses or words (« je regarderai », « quel est le
nom de »): it follows the dictation's own orders by removing them. The 9B
missed « tu vois » and « quoi » and kept « Paul, enfin non, » once. Neither
the light level nor Claude invented a number or a word outside the
vocabulary. The already-clean texts and both « non » traps came back
unchanged from every model at the light level.

**End to end (`say`, Parakeet, Qwen3.5 4B light).** Parakeet kept every
« euh » and « um » `say` spoke, wrote « ORPC » and « ton stack query » for
oRPC and TanStack Query; the 4B removed every filler and first choice
(100 %, 100 %), and wrote « oRPC » and « TanStack Query » from the
vocabulary: the only new words in the end-to-end outputs are those two
terms. 0.79 / 1.23 s (p50 / p95) on 8 dictations of 3.7 to 7.2 s, Parakeet
itself 53–105 ms.

## Memory and energy

| Model      | Resident, warm (RSS) | Footprint (dirty) | Idle, warm (30 s)         | Load      |
| ---------- | -------------------: | ----------------: | ------------------------- | --------- |
| Qwen3.5 2B |           0.9–1.4 GB |        0.2–0.3 GB | 0.18 % CPU, top power 0.9 | 1.5 s     |
| Qwen3.5 4B |           2.9–3.0 GB |        0.3–0.5 GB | 0.17 % CPU, top power 0.9 | 1.5–2.5 s |
| Qwen3.5 9B |           5.3–5.9 GB |        0.3–0.5 GB | 0.22 % CPU, top power 1.2 | 1.0–2.8 s |

The weights are the model file, mapped: most of the resident size is clean
pages macOS can take back, which is why the footprint stays under 0.5 GB,
but while the GPU works on them they are in memory. A warm server waiting
costs almost no energy (llama-server sleeps on its socket); what it costs is
memory. Loading on demand costs one load per dictation after an idle spell:
1.5–2.5 s with the file in the page cache, 11.8 s once from disk under a
load of 30. A dictation lasts about 10 s at the median (33 words), so a load
started at the key's press is over before the release in most cases. Idle
wakeups were not read (`top` gave none for the column).

## Téo's dictations (counts only)

1,017 dictation episodes (Hex's and Sondine's, the « Dictées » lane), 53,575
words; 33 words at the median, 115 at the 90th percentile, 474 at most.
Share of dictations holding at least one:

| Pattern                                                                   |    Dictations | Per 1,000 words |
| ------------------------------------------------------------------------- | ------------: | --------------: |
| Hesitation (euh, heu, hum, bah, ben, um, uh)                              |           2 % |             0.4 |
| « bon »                                                                   |          11 % |             2.3 |
| « du coup »                                                               |          10 % |             2.2 |
| A self-correction cue (« , non, », pardon, je veux dire, plutôt, I mean…) | 8 % (at most) |             1.8 |
| « en fait »                                                               |           5 % |             1.0 |
| « genre »                                                                 |           3 % |             0.7 |
| A word repeated                                                           |           3 % |             0.6 |
| « voilà »                                                                 |           3 % |             0.6 |
| A list cue (premièrement, tiret…)                                         |           1 % |             0.3 |

The speech models already drop most hesitations: Cohere and Parakeet wrote
« euh » in 2 % of Téo's dictations, and never in the 87 left in Hex's
history nor the 40 of Sondine's last day. What stays is discourse (« bon »,
« du coup », « en fait »: often meaningful, which the light level keeps) and
self-corrections. The self-correction count is an upper bound (« plutôt »
and « pardon » are often meant). A text with none of the light level's cues
(hesitation, « genre », « tu vois », a closing « quoi », a repeated word, a
self-correction or list cue) is at least 81 % of them.

## The product path (phase 2)

The controller's own cleaner (`apps/desktop/src/core/dictation/cleaner.ts`)
over the product's engine (`createCleanupEngine`: Qwen3.5 4B, llama.cpp
`b12233`, its own socket), on the 34 invented cases at the light level,
under `nice -n 19`, the load between 3 and 10. What the paste waits more
than without a cleanup, from the text to the answer checked:

| Case                                                             | Added wait                                |
| ---------------------------------------------------------------- | ----------------------------------------- |
| Cleanup off                                                      | none: nothing loads, nothing runs         |
| Nothing to clean (13 of the 34: the gate's regular expressions)  | 0.01 ms median, 0.14 ms at most           |
| Cleaned, model warm (20 of 34)                                   | 0.84 s median, 1.32 s p95, 1.97 s at most |
| The first after a load, released 3 s after the press (5 cases)   | 1.32–1.57 s; one past its deadline, raw   |
| The same, with the instructions read once at the press (5 cases) | 0.84–1.38 s, all cleaned                  |
| Released at once after the press, the model still loading        | the deadline (1.4 s), then the raw text   |
| A long message (60 words, `fr-prose-1`)                          | its deadline (2.8 s), then the raw text   |

So a sentence with something to clean is in the field about 1.1 s after
the release (0.25 s of transcription and paste, ADR 056, and 0.84 s of
cleanup) instead of 0.25 s; one with nothing to clean, as before. The
reading of the instructions at the press (`prepare`: the model loaded,
then asked one token with them, nothing of what is said) became part of
the product after this measure.

**Memory**: the server with the 4B loaded, 3.0 GB resident (RSS), 0.50 GB
of footprint (the weights mapped from the file). **Unloaded** 300.1 s after
the last cleanup, by the cleaner's timer (`dictation.cleanup-unloaded`),
measured; nothing of it runs while the setting is off.
