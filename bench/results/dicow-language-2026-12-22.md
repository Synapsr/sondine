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
