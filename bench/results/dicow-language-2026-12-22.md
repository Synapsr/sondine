# DiCoW: hearing the right language

DiCoW is told one language per request. When the request names none, the
worker asks the model once and keeps the answer: when it is wrong, the whole
conversation comes out **translated**. One Italian reading in forty did. This
method was written and committed before the figures.

## Today's rule

Native worker and `worker.py` alike: the one 30 s window where most frames
have a voice, every frame marked as the target's (the silence after a short
recording too), the most probable language wins.

## Data

Public, CC BY 4.0 or as noted, cut and scored outside the repository.

- **One voice, short:** FLEURS test (French, English, German, Spanish,
  Italian), 60 sentences each, silence before the first word removed, cut to
  1, 2, 3, 5 and 10 s. Multilingual LibriSpeech test (French, German, Spanish,
  Italian), 40 cuts each, to 30 s too.
- **Conversations, short:** cuts of 1, 2, 3, 5, 10 and 30 s that start where a
  turn starts: SUMM-RE test (French, 8 meetings), ICSI (English, 4 meetings)
  and AMI (English, 4 meetings; DiCoW was trained on AMI). The turns are the
  product's diarizer's.
- **Long:** the same meetings and the 40 two-minute readings, every 30 s
  window, from which requests of 1, 2, 5, 10 min and the whole are put
  together.
- **Two languages:** conversations put together from FLEURS sentences, one
  voice in French, one in English, in shares of 80/20, 65/35 and 50/50. Put
  together, not recorded: nobody hesitates or mixes inside a sentence.

## Rules compared

1. today's;
2. silence marked as silence, voices as the target;
3. several windows, their log-probabilities added: the 3, 5 most active, or
   all;
4. the voice that speaks most in the window, with its own mask;
5. one window, and more only when the first is in doubt;
6. a short recording repeated to fill the 30 s;
7. a language proposed by the Mac, as a tie-break: simulated only;
8. (added after the first 80 clips, before any total) the model's own leaning
   taken off: on silence it says English, and nearly every error went there.

## How a rule is chosen

Speakers and meetings are split in two halves. Thresholds are set on the
first half and the figures given are the second's. The simplest rule within
one error in a hundred of the best wins, and it must cost at most a few
encoder passes per request. Figures: errors by language and by length, before
and after, and which language a two-language conversation gets.

# Results

A Mac with an M2, 16 GB, `Q8_0` unless said. Published in two steps: the
native worker first, `worker.py` after it. The Multilingual LibriSpeech cuts
and part of the FLEURS and conversation cuts had not run when the rule was
chosen: 836 cuts are counted here, and the 16 meetings whole.

## The choice

**English is kept only when it is 20 times more probable than any other
language** (3 nats taken off its log-probability); one window, as before, at
no cost. On plain silence the model says English at 0.44, Russian at 0.11,
Japanese at 0.07: it leans to English when it hears little, and 53 of the 58
errors were English.

Where 20 comes from, over the 836 cuts (378 not in English, 458 in English):

| English must be ahead by | 1 (before) | 5   | 10  | **20** | 30  | 50  | 100 |
| ------------------------ | ---------- | --- | --- | ------ | --- | --- | --- |
| other languages missed   | 58         | 29  | 25  | **21** | 20  | 18  | 16  |
| English missed           | 0          | 0   | 0   | **0**  | 0   | 1   | 1   |

The English cut closest to being lost had English 40 times ahead. On the two
halves of the speakers and meetings, the errors outside English go from 32 to
11 of 172, and from 26 to 10 of 206.

## Errors before → after, by length

| cuts                       | 1 s           | 2 s          | 3 s          | 5 s         | 10 s        | 30 s        | all               |
| -------------------------- | ------------- | ------------ | ------------ | ----------- | ----------- | ----------- | ----------------- |
| French, SUMM-RE            | 9 → 2 / 36    | 6 → 3 / 34   | 2 → 0 / 25   | 3 → 0 / 32  | 2 → 0 / 36  | 1 → 0 / 36  | 23 → 5 / 199      |
| French, FLEURS             | 0 → 0 / 9     | 1 → 0 / 11   | 0 → 0 / 9    | 0 → 0 / 7   | 0 → 0 / 8   | —           | 1 → 0 / 44        |
| German, FLEURS             | 6 → 4 / 8     | 5 → 3 / 13   | 3 → 0 / 10   | 1 → 1 / 6   | 0 → 0 / 11  | —           | 15 → 8 / 48       |
| Italian, FLEURS            | 6 → 5 / 9     | 4 → 3 / 8    | 5 → 0 / 8    | 2 → 0 / 10  | 2 → 0 / 9   | —           | 19 → 8 / 44       |
| Spanish, FLEURS            | 0 → 0 / 9     | 0 → 0 / 7    | 0 → 0 / 12   | 0 → 0 / 10  | 0 → 0 / 5   | —           | 0 → 0 / 43        |
| English, AMI, ICSI, FLEURS | 0 → 0 / 81    | 0 → 0 / 68   | 0 → 0 / 81   | 0 → 0 / 73  | 0 → 0 / 81  | 0 → 0 / 74  | 0 → 0 / 458       |
| **all**                    | 21 → 11 / 152 | 16 → 9 / 141 | 10 → 0 / 145 | 6 → 1 / 138 | 4 → 0 / 150 | 1 → 0 / 110 | **58 → 21 / 836** |

Of the 21 errors left, 20 last 1 or 2 s: 8 German, 8 Italian, 5 French, and one
of the German ones lasts 5 s. A few now go to a language nobody speaks there
(one French cut of 2 s to Chinese) instead of English.

## Whole meetings

Every 30 s window: French 8 → 0 wrong of 319, English 0 → 0 of 336. Requests
put together from them: French 1 min 1 → 0 of 163, and none wrong before or
after at 2, 5, 10 min and whole.

## What was not kept

- **More windows without the correction:** worse. Three, five or all windows
  of a French minute: 4 wrong of 163, against 1 with one window.
- **Silence marked as silence, or the main voice's own mask:** far worse, up
  to 34 wrong of 36 on French cuts of 1 s.
- **A short recording repeated to fill 30 s:** no clear gain.
- **The whole silence distribution taken off** (instead of English alone): 26
  to 27 errors at 0.5 to 0.75 of it, and more languages nobody speaks.

## Two languages in one conversation

French and English FLEURS sentences in turn, five minutes, six conversations
a line. How many get French:

| share of English | before | after     | after, three windows added |
| ---------------- | ------ | --------- | -------------------------- |
| 20 %             | 3 / 6  | 4 / 6     | 6 / 6                      |
| 35 %             | 1 / 6  | 6 / 6     | 6 / 6                      |
| 50 %             | 1 / 6  | 4 / 6     | 6 / 6                      |
| 65 %             | 0 / 6  | 0 / 6     | 0 / 6                      |
| 80 %             | 0 / 6  | **3 / 6** | 0 / 6                      |

Behaviour does change. Leaving out the even share, the main language is found
in 19 of 24 conversations against 16, but **a mostly English conversation with
some French can now come out in French**: the single window may hold a French
sentence. Three windows added, with the correction, find it in 24 of 24, for
two more encoder passes (about 2 s on this M2) on requests over 30 s. It
changes nothing where one language is spoken, so it is left as a next step.

## Same language, same text

The worker before and after, on whole requests. `Q5_0`, 32 requests (five
two-minute readings, 8 French and 8 English cuts, 12 cuts the old rule got
wrong, one of them drawn twice): 22 keep their language and answer the same,
byte for byte (text, times, voices); 10 change language, all from English to
the right one. `Q8_0`, two runs: 32 answers keep their language, all 32
identical; 10 change, nine to French and one to Chinese. The Italian reading that came out in
English in `Q5_0` is now in Italian.

## The other weights

200 of the cuts of 1 to 5 s heard again in `Q5_0`: outside English 35 → 11
wrong of 150 (`Q8_0` on the same ones: 27 → 9), English 0 → 0 of 50, and the
two weights choose the same language on 198 of 200. `F16` was not measured.
