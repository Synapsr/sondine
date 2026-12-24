# DiCoW and the user's words: given while it transcribes

DiCoW writes names it does not know as it hears them: a product's name
under several spellings, or a common word that sounds the same. The
Vocabulary (ADR 046) only acts after it, on words written with a capital.
This study asks what giving DiCoW the list **while it transcribes** gains
in names, what it invents, and what it costs the rest of the text. A study,
not a feature: nothing in the app changes. This method and the rule of
choice were written and committed before any figure.

## What exists

- **A prompt** before `<|startoftranscript|>` (`<|startofprev|>` and text) is
  Whisper's own way of being told words. It biases without training, but a
  bare list of entities can make the model hallucinate on hard audio
  ([CB-Whisper, LREC 2024](https://aclanthology.org/2024.lrec-main.262.pdf)),
  and textual prompts often hurt Whisper more than they help
  ([Do Prompts Really Prompt?, 2024](https://arxiv.org/abs/2406.05806)).
  DiCoW was fine-tuned without prompts; one try of a punctuated prompt on 5
  cuts had already spoiled a word.
- **A tree of the words** whose tokens get a bonus while a hypothesis follows
  them, the bonus taken back if it leaves the tree unfinished: shallow fusion
  over a prefix tree, in beam search
  ([TCPGen for Whisper, 2023](https://arxiv.org/abs/2306.01942);
  [zero-shot trie biasing, 2025](https://arxiv.org/abs/2508.17796)).
- **Checking a candidate against the audio** (forced decoding of two
  spellings on the same encoder output) is the verification step of
  keyword spotting; we found no study of it as a correction for Whisper.

## The methods

Same cuts, same build (whisper.cpp v1.8.3, Sondine's patch, `Q8_0`), the
worker run outside any sandbox, one request at a time, under the shared
DiCoW lock and `nice`. The words go to the worker as a member of the
`transcribe` message, `words`: one capability of the engine contract, never
a model's name. DiCoW writes lower case without punctuation, so the words
are given in lower case, accents kept.

0. **Today**, and today followed by `vocabulary/4` as the app runs it
   (capitals and punctuation by `sondine-readable`, then the rule), with the
   list as Vocabulary words, no heard forms.
1. **A, prompt**: `<|startofprev|>` then the words, `carry_initial_prompt`,
   on every window, nothing of the window before (`n_max_text_ctx` exactly the
   prompt's length). Two forms: the bare list (words separated by spaces), and
   a sentence without punctuation (« on parle ici de x y et z »). whisper.cpp
   keeps at most 223 prompt tokens: a longer list loses its first words.
2. **B, boost while decoding**: a tree of each word's tokens (with and without
   the leading space). At each step of a voice's greedy decoding, the tokens
   that continue a word of the list from where the current word stands get
   `+λ` on their logits; the first token of a word `+λ₀`. No bonus once a word
   is complete. **Greedy**: there is no beam today, so a bonus cannot be taken
   back once its token is chosen. The worker counts the words that entered
   the tree under a bonus and left it unfinished (« broken words »), and they
   are scored as errors like any other. λ and λ₀ are set on the first half.
3. **C, second opinion in place**: the text is decoded as today. Where words
   of a segment (one to three in a row) sound like a word of the list (same
   `phonetic-fr/2` key, or one edit apart on a key of five sounds or more,
   same first sound), lower case included, the worker encodes that window
   again for that voice (same STNO mask, same offset) and decodes both
   spellings after the same prefix (the window's tokens up to there), each
   followed by the token that came after. It replaces the words only when
   the list's spelling is more probable by at least `τ` nats. The rest of the
   text does not move: same tokens, same times; the replaced words take the
   span of the ones they replace. τ is set on the first half.
4. **D, a combination**, only if the figures call for it.

## Data

Public, licences that allow commercial use, cut and scored outside the
repository (`/Volumes/T7`). No private name anywhere: the names are those of
the public recordings.

- **Names spoken**: VoxPopuli French (European Parliament, CC0), test and
  validation. A name is a word written with a capital mid-sentence in
  `raw_text` and never in lower case in either split, in at most three cuts
  (« Šefčovič », « Frontex », « Omarjee »…). Every cut that holds one, whole.
- **Conversation, no listed word spoken**: SUMM-RE test (CC BY-SA 4.0, 8
  meetings, the diarizer's turns as the app gets them), in 5-minute slices.
- **Short traces**: turns under 1.5 s cut from the same meetings, one request
  each, as the app sends a short recording.
- **English control** (after French): VoxPopuli English test (CC0), cuts that
  hold a name, chosen as for French.

**The lists.** Each request gets a list of 20, 100 or 500 words, the smaller
inside the larger, made of:

- the names spoken in the cut (VoxPopuli only);
- **traps**, chosen to be heard: a real name or a product-like spelling that
  sounds like a common word **spoken in that request** (« ryan » for « rien »,
  « louez » for « loué »): names of the VoxPopuli splits, French and English, sharing a
  `phonetic-fr/2` key with a word of the reference,
  then spellings of the reference's own words that keep their key (« kalm »
  for « calme »). A quarter of the list at most;
- **others**: names of other cuts, never spoken in this one.

A trap list built from the reference is much denser in look-alikes than a
user's own list: the invented names per hour measured here are a pessimistic
bound.

**The halves.** VoxPopuli by speaker (a cut without a speaker id by its
session), SUMM-RE by meeting, the traces with their meeting. λ, λ₀ and τ are
set on the first half; every figure given is the second half's.

## Measures

- **Names found**: occurrences of a listed name in the reference that the
  output writes exactly (case aside, accents counted), over the occurrences
  spoken; also on the names today misses.
- **Names invented**: occurrences of a listed word in the output beyond those
  in the reference, per hour of audio, apart for traps and others, and per
  100 short traces. **This is the measure that decides.**
- **The rest of the text**: WER outside the list's words (alignment of the
  whole output, errors on reference words not in the list and insertions not
  in the list), tcpWER on the meetings (meeteval, 5 s collar), the voice of
  each word against today's, word start times against the reference's
  (median error), the loop guard's events, the language chosen.
- **Cost**: time of the request and peak memory, lists of 20, 100 and 500.
- **By length**: whole cuts and slices apart from traces under 1.5 s.

## The rule of choice

On the second half, list of 100:

1. **Eligible** only if, against today on the same requests:
   - at most **1 name invented per hour** of conversation more (traps and
     others together), and at most **1 per 100 short traces** more;
   - WER outside names worse by at most 0.5 point, tcpWER by at most 0.5
     point, the median word time moved by at most 10 ms, at least 99 % of
     the words with the same voice, and no more than 1 loop event per hour
     more;
   - at most 15 % more time on the meetings' slices and 100 MB more memory.
2. Among the eligible, the most names found. Within 2 points of each other,
   the cheaper one.
3. It is **worth it** only if it finds at least **10 points** more of the
   names spoken than today followed by `vocabulary/4`. Otherwise the answer is
   that none is.

**Early stop** (added 2026-12-23, before any figure of A, B or C, to spare
the GPU). Every variant runs first on the first half with the list of 100.
One that already invents more than 5 times the ceiling of rule 1 there (more
than 5 names per hour of conversation, or 5 per 100 short traces, beyond
today) is noted « not eligible », and neither its other sizes nor the second
half are run. The figures it got are given as they are.

A and B change the decoding, so the language and the loop guard can move;
C changes only the words it replaces, so the language cannot.

## Results

Every figure from here was measured after the sections above were
committed. French, VoxPopuli FR cuts with a name (« VoxPopuli »), SUMM-RE
5-minute slices (« meetings », 40 min a half) and SUMM-RE traces under 1.5 s
(« traces »).

**Three changes to the method, made while it ran.**

- **The words go as a user writes them, not in lower case.** A lower-case
  list made DiCoW write the whole output in lower case on VoxPopuli, where it
  otherwise writes capitals and punctuation, and that spoiled the text more
  than any name gained. So the words are given with a capital first letter.
  B's tree holds each word as given, in lower case and capitalised. C
  compares case aside. Names are scored case aside, as written above.
- **B's grid was widened** after its first three settings, (3, 0), (5, 0)
  and (3, 1), barely moved the text: (8, 0), (5, 2) and (8, 3) were added,
  on the first half too.
- **C's time was measured with the list of 500 only**: its gain stopped it
  before the lists of 20 and 100 (below).

Before any figure, C had a bug: it read the logits of a batched decode from
the first row instead of the last, so it compared spellings on the wrong
step. Its first runs were thrown away and C ran again.

### Without a list, the worker is today's

The worker of this branch, built by `apps/desktop/scripts/dicow-worker.mjs`
itself (the new patch checked by its sha256), run with no `words` member,
gave the output of today's worker (the patch and worker of `main`) on all 606
French requests, member for member: text, segments, tokens, word times,
voices, loop guard, windows, languages (`identity.py`; only the time each
took differs). C at an unreachable τ (it weighs every candidate of the list
of 500, replaces none) gave today's output on all 606 French requests, apart
from the added `words` member of `end`: text, segments, tokens, word times,
voices, loop guard, windows, languages.

### First half, list of 100: choosing the settings

| condition              | VoxPopuli names found | invented on VoxPopuli: traps / others (per hour) | invented in meetings (per hour) | traces with a name invented (of 96) | WER outside names, VoxPopuli | tcpWER, meetings |
| ---------------------- | --------------------- | ------------------------------------------------ | ------------------------------- | ----------------------------------- | ---------------------------- | ---------------- |
| today                  | 196 / 263 (74.5 %)    | 3 / 0 (4.9)                                      | 0                               | 0                                   | 10.77                        | 31.62            |
| today + `vocabulary/4` | 196 (74.5 %)          | 114 / 0 (184.9)                                  | 2 (3.0)                         | 1                                   | 12.50                        | 31.64            |
| A, bare list           | 213 (81.0 %)          | 13 / 1 (22.7)                                    | 1 (1.5)                         | 1                                   | 12.13                        | 32.34            |
| A, sentence            | 212 (80.6 %)          | 11 / 1 (19.5)                                    | 2 (3.0)                         | 1                                   | 11.17                        | 32.48            |
| B (3, 0)               | 197 (74.9 %)          | 3 / 0 (4.9)                                      | 0                               | 0                                   | 10.77                        | 31.67            |
| B (5, 0)               | 198 (75.3 %)          | 5 / 0 (8.1)                                      | 0                               | 0                                   | 10.82                        | 31.67            |
| B (3, 1)               | 199 (75.7 %)          | 4 / 1 (8.1)                                      | 0                               | 0                                   | 10.82                        | 31.46            |
| B (5, 2)               | 202 (76.8 %)          | 8 / 1 (14.6)                                     | 1 (1.5), 1 loop                 | 0                                   | 11.40                        | 32.23            |
| B (8, 0)               | 195 (74.1 %)          | 9 / 0 (14.6)                                     | 12 (18.0)                       | 1                                   | 11.12                        | 31.76            |
| B (8, 3)               | 200 (76.0 %)          | 15 / 4 (30.8)                                    | 22 (33.0), 16 loops             | 5                                   | 11.87                        | 33.37            |
| C, τ = −1.5 nats       | 199 (75.7 %)          | 3 / 0 (4.9)                                      | 0                               | 0                                   | 10.77                        | 31.62            |

- **A**: +6.5 points of names, but 18 names per hour invented beyond today
  on VoxPopuli, more than 5 times the ceiling: **not eligible** by the early
  stop, so no other size and no second half were run. Its text is also
  worse outside names (+1.4 point of WER, +0.7 of tcpWER). The sentence form
  does no better. On a short trace A wrote « Cihan Kosti Huitan » for « si un
  gosse de huit ans ».
- **B**: λ is added to the tokens that continue a word of the tree, λ₀ to
  the first token of a word. With λ₀ = 0, B only finishes a name DiCoW has
  already started, so it barely moves anything (4 to 13 tokens changed on
  VoxPopuli). With λ₀ > 0 it starts names that were not said. (8, 0) and
  (8, 3) are not eligible by the early stop. (3, 1) has the most names among
  those that stay near the ceiling, and (3, 0) is the only one that adds no
  invented name. Both went to the second half.
- **C**: τ ≥ 0 replaces nothing; τ = −1.5 recovers 3 of the 67 names today
  misses without one invented name more; τ = −2 invents one. τ = −1.5 went to
  the second half.
- **What C cannot catch, by construction.** Of the 150 names today misses on
  VoxPopuli (both halves), DiCoW writes 92 with a different phonetic key, or
  drops them, or merges them into other words (« l'humidité » for a name of
  two syllables): C only looks where the key matches, so it never sees them.
  On the 58 it can see, the audio rarely backs the list's spelling: the best
  spoken name scores −0.34 nats against what DiCoW wrote (« Egypte » →
  « Égypte »), most below −1.

### Second half, list of 100: the figures that decide

Against today on the same requests (VoxPopuli 199 cuts, 0.67 h; meetings 40
min; 118 traces).

| condition              | VoxPopuli names found        | invented on VoxPopuli: traps / others | invented in meetings                | traces with a name invented | WER outside names, VoxPopuli | tcpWER, meetings | same voice | loops |
| ---------------------- | ---------------------------- | ------------------------------------- | ----------------------------------- | --------------------------- | ---------------------------- | ---------------- | ---------- | ----- |
| today                  | 233 / 315 (74.0 %)           | 5 / 0                                 | 1                                   | 0                           | 9.84                         | 33.91            | n/a        | 0     |
| today + `vocabulary/4` | 240 (76.2 %), 7 / 82 missed  | 90 / 0                                | 9                                   | 1                           | 11.04                        | 33.99            | 100 %      | 0     |
| B (3, 1)               | 244 (77.5 %), 13 / 82 missed | 6 / 1                                 | 3 (« Philippe », « big », « dieu ») | 0                           | 9.88                         | 34.24            | 100 %      | 0     |
| B (3, 0)               | 236 (74.9 %), 3 / 82 missed  | 5 / 1                                 | 1                                   | 0                           | 9.75                         | 33.89            | 100 %      | 0     |
| C, τ = −1.5            | 237 (75.2 %), 4 / 82 missed  | 4 / 0                                 | 1                                   | 0                           | 9.85                         | 33.91            | 100 %      | 0     |

No condition changed the language chosen. Neither B nor C moved the median
word start in meetings by more than 0.3 ms (`vocabulary/4` goes through
`sondine-readable`, whose word times are not comparable).

With the lists of 20 and 500, C finds the same 237 names; with 500 it
invents one other name (« Cañete »). `vocabulary/4` invents 41 traps with the
list of 20 and 95 with 500 (and 50 in meetings).

**By the rule.** B (3, 1) invents 2 names more than today in 40 minutes of
meetings (+3 per hour, the ceiling is +1): not eligible. B (3, 0) and C stay
within the ceilings on invented names and on the rest of the text. The best
gain, B (3, 1)'s, is 1.3 points above today + `vocabulary/4`, the second
best 3.5 points above today alone; the bar is 10 points above today +
`vocabulary/4`. **None is worth it.**

**Without traps** (the same list of 100 minus its traps: what a user's own
list looks like; the rule is read with traps). B (3, 1) finds 245 / 315
(77.8 %, +3.8 points), and invents 1 other name on VoxPopuli (« Jean ») and 2
in meetings (« big », « dieu »), where today with the same list invents none.

**`vocabulary/4` on these lists** is a separate finding, about the app as it
is. Of its 90 invented names on VoxPopuli (second half, list 100), 85 align
with the word they replaced. 77 were written with a capital mid-sentence: 42
common words in an institution or a title (« Conseil » → « Konseil »,
« Commissaire » → « Kommissaire », « Droits », « Égalité », « Parlement »)
and 35 place names (« Canada » → « Kanada », « Chine », « Libye »). Only 1 was
the first word of a sentence; 7 were in lower case (« madame » →
« Madamez »). The lists here put a quarter of look-alikes in every request,
far more than a user's list, but a respelling of a common word that keeps
its key is exactly what a product name can be.

### English check

VoxPopuli English, second half (141 cuts, 0.5 h), list of 100, B (3, 1):
159 / 210 names found against 153 today (75.7 % against 72.9 %, +2.8 points);
11 invented against 12 today. The English traps (« Russia », « Europe »)
are written as often by today as with B: most come from the normalisation of
plurals and possessives, so only the difference counts.

### Cost

The machine is shared, so B's time was measured on the same 22 requests of
the second half (2 meeting slices, 20 VoxPopuli cuts), with no list and with
the lists of 20, 100 and 500, taking turns, two rounds (`timing.py`). The
same condition varied by up to 25 % from one round to the next.

| B (3, 1)        | list of 20 | list of 100 | list of 500 |
| --------------- | ---------- | ----------- | ----------- |
| time, meetings  | −6 %       | −7 %        | −16 %       |
| time, VoxPopuli | +4 %       | +4 %        | −11 %       |
| peak memory     | +25 MB     | +25 MB      | +40 MB      |

B costs nothing measurable here: a bonus added to a hundred logits at each
step weighs nothing beside the decoder. C, with the list of 500 (every
candidate weighed): +125 % of time in meetings, +85 % on VoxPopuli, +4 % on
traces (against today's runs, not taken in turns, so a rough figure), and
+100 to +120 MB. Each candidate costs one encoding of its window again and a
forced decode of both spellings. A: +100 MB, and a prompt of up to 223 tokens
before every window.

## Recommendation

1. **None is worth it**: no method reaches the bar of 10 points above today
   followed by `vocabulary/4`. If one had to ship, only B with λ₀ = 0 adds no
   invented name, and it gains under a point.
2. **Gain**: the best, B (3, 1), finds 3.5 points more names than today (1.3
   above today + `vocabulary/4`), 2.8 more in English. A finds 6.5 more (on
   the first half: it stopped there), C 1.2.
3. **Invented**: B (3, 1) adds 3 names an hour in meetings, with traps or
   without (« big », « dieu »). A adds 18 an hour on VoxPopuli. C adds none.
4. **Cost**: B, nothing measurable in time and 25 to 40 MB. C, +85 to +125 %
   of time. A, +100 MB and a worse text outside names.
5. **Not known**: names DiCoW never writes on its own (a product, a made-up
   name), which these public names are not. That is the private test on a
   user's own calls. Also unknown: a beam, which would let B take a bonus
   back. Today's decoding is greedy.
