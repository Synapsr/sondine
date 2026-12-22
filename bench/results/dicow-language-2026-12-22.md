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

A Mac with an M2, 16 GB, `Q8_0` unless said. Published in steps: the
native worker first, `worker.py` after it. The Multilingual LibriSpeech cuts
had not run when the rule was chosen, and have their own table; part of the
FLEURS and conversation cuts never ran: 836 are counted, and the 16 meetings
whole.

## The choice

**English is kept only when it is 20 times more probable than any other
language** (3 nats taken off its log-probability); one window under a minute,
three above (see « Two languages »). On plain silence the model says English at 0.44, Russian at 0.11,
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

Multilingual LibriSpeech was heard after the rule was chosen, on readers it
had never been set on, at 3, 5 and 30 s:

| readings | 3 s          | 5 s          | 30 s        | all               |
| -------- | ------------ | ------------ | ----------- | ----------------- |
| French   | 0 → 0 / 40   | 0 → 0 / 40   | 0 → 0 / 40  | 0 → 0 / 120       |
| German   | 6 → 2 / 40   | 4 → 2 / 40   | 1 → 1 / 40  | 11 → 5 / 120      |
| Italian  | 13 → 4 / 40  | 8 → 3 / 40   | 0 → 0 / 40  | 21 → 7 / 120      |
| Spanish  | 1 → 0 / 40   | 1 → 0 / 40   | 0 → 0 / 40  | 2 → 0 / 120       |
| **all**  | 20 → 6 / 160 | 13 → 5 / 160 | 1 → 1 / 160 | **34 → 12 / 480** |

So the errors left are not only at 1 or 2 s: old Italian and German read aloud
is still misheard at 3 and 5 s, about one time in fifteen. With these, 20 stays
the right place: 92 → 33 errors of 1,316 cuts, against 31 at 30, and 29 with
the first English cut lost at 50.

## Whole meetings

Every 30 s window: French 8 → 0 wrong of 319, English 0 → 0 of 336. Requests
put together from them: French 1 min 1 → 0 of 163, and none wrong before or
after at 2, 5, 10 min and whole.

## What was not kept

- **More windows without the correction:** worse on one language. Three, five or all windows
  of a French minute: 4 wrong of 163, against 1 with one window.
- **Silence marked as silence, or the main voice's own mask:** far worse, up
  to 34 wrong of 36 on French cuts of 1 s.
- **A short recording repeated to fill 30 s:** no clear gain.
- **The whole silence distribution taken off** (instead of English alone): 26
  to 27 errors at 0.5 to 0.75 of it, and more languages nobody speaks.

## Two languages in one conversation: three windows

The single window with the correction had a cost: a mostly English
conversation with some French could come out in French, when that window held
a French sentence. So a long request is now heard on three windows: the most
active 30 s, then the most active 30 s that overlap none before, whole in the
recording and with 3 s of voice at least. Their log-probabilities are added,
English 20 times less probable on each. A recording under a minute has one
window: nothing changes for it, the cuts above included.

French and English FLEURS sentences in turn, five minutes, 16 conversations a
line (a first try with 6 had said 24 right of 24: too few to trust). How many
come out in the lesser language:

| share of English | before  | one window, 20 | **three windows, 20** |
| ---------------- | ------- | -------------- | --------------------- |
| 10 %             | 7 / 16  | 0 / 16         | **0 / 16**            |
| 20 %             | 8 / 16  | 2 / 16         | **0 / 16**            |
| 35 %             | 11 / 16 | 0 / 16         | **0 / 16**            |
| 65 %             | 1 / 16  | 10 / 16        | **6 / 16**            |
| 80 %             | 1 / 16  | 6 / 16         | **0 / 16**            |
| 90 %             | 0 / 16  | 6 / 16         | **0 / 16**            |
| all              | 28 / 96 | 24 / 96        | **6 / 96**            |

At an even share, French is given 3, 11 and 13 times of 16. What is left is
at 65 % of English, where the lesser language is a third of the conversation.
Other ways to put the same three windows together (another threshold, taken
once or on each, the mean of the probabilities, a majority), compared on one
half of the conversations and checked on the other, gave from 3 errors of 96
up; the best are too close to this one to be told apart, so the threshold
measured on one language stays.

One language, with the windows the worker itself chooses: 461 requests, none
wrong. French meetings cut to 1 min (155, one wrong before), 2 min (77), 5 min
(29), 10 min (13) and whole (8); English ones to 2 min (83), 5 min (33), 10 min
(15) and whole (8); 40 two-minute readings in French, German, Spanish and
Italian.

Cost on a 20 min meeting: 5.3 s for the two more windows (median of 7, this M2
busy with other work), of 375 s for the whole request. Nothing under a minute.

## Same language, same text

The worker before and after, on whole requests. `Q5_0`, 32 requests (five
two-minute readings, 8 French and 8 English cuts, 12 cuts the old rule got
wrong, one of them drawn twice): 22 keep their language and answer the same,
byte for byte (text, times, voices); 10 change language, all from English to
the right one. `Q8_0`, two runs: 32 answers keep their language, all 32
identical; 10 change, nine to French and one to Chinese. The Italian reading that came out in
English in `Q5_0` is now in Italian.

Three windows against one (`Q8_0`): 28 requests, a 20 min meeting among them,
all identical.

## The other weights

200 of the cuts of 1 to 5 s heard again in `Q5_0`: outside English 35 → 11
wrong of 150 (`Q8_0` on the same ones: 27 → 9), English 0 → 0 of 50, and the
two weights choose the same language on 198 of 200. `F16` was not measured.

## The Cloud's worker

`worker.py` chooses by the same rule, on the same windows and the same
examples. It differs in one thing: it fills a recording under 30 s with zeros
in the spectrogram, where zero is not silence but a flat noise. The same 200
short cuts, given to the model on this Mac as `worker.py` makes them and with
real silence instead:

| after the recording   | outside English, before | with the rule | English    |
| --------------------- | ----------------------- | ------------- | ---------- |
| zeros, as `worker.py` | 39 / 150                | **9 / 150**   | 0 → 0 / 50 |
| silence               | 26 / 150                | 9 / 150       | 0 → 0 / 50 |

So the zeros made the Cloud's defect worse, and the rule makes up for them:
they stay. This table is `Q8_0` in whisper.cpp, with `worker.py`'s spectrogram.

The new `worker.py` itself then ran with the real model on the server's GPU, beside the service, on 16 public
clips: the two German ones of 2 and 5 s went from English to German, the other
fourteen kept their language, and silence gave an empty answer. It added at
most 2 s on 200 s of sound, and serves the Cloud since 2026-12-22, 19:11.
