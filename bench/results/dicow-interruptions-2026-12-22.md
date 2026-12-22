# DiCoW: the words said over someone else

What becomes, in Sondine's native DiCoW (ADR 067), of the words said during
an interruption, and of short interventions. This method was written and
committed before any figure was read; the figures come under it.

## Data

- **French:** the eight meetings of SUMM-RE's test part, as in
  `diarization-dicow-2026-12-12.md`, with their word times.
- **English:** four meetings of AMI's test part (EN2002a, ES2004a, IS1009a,
  TS3003a; CC BY 4.0), headset mix and table microphone, with AMI's manual
  words and their times. DiCoW was trained on AMI's train part: these
  figures check the port in English, not how it does on unknown meetings.
- The turns are the product's own (Nemotron-3-Diarization 99M `Q8_0`), never
  the reference's.

English is scored twice (added before any AMI run). Whisper's normalizer
expands contractions on both sides, « isn't » and « is not » alike, and
« Paul's » as « paul is »: DiCoW writes them expanded, which is a matter of
form. The plain count (`en-plain`) removes only case and punctuation, so it
counts that form as errors.

## Method (`apps/bench/src/asr/dicow-native/score.py`)

1. **Words.** Both sides normalized as for tcpWER (`fr-norm/1` in French,
   Whisper's English normalizer in English). A word that gives several
   tokens shares its time between them.
2. **Over someone.** A reference word is said over someone when other
   speakers' reference words cover at least half of its time; else alone.
3. **Voices.** Each reference speaker is paired with the transcript's voice
   tcpWER pairs them with, once per meeting. Each pair's words are aligned
   as tcpWER does (collar 5 s).
4. **What becomes of a reference word:**
   - _found_: the same word, in its own voice;
   - _wrong voice_: not found, but the same word is left over in another
     voice within 1 s (each left-over word serves once, the nearest first);
   - _changed_: another word stands in its place, in its own voice;
   - _missed_: nothing.

   The transcript's words left after that are _invented_, counted per 100
   reference words, and said over someone when another voice of the
   transcript covers half of their time.

5. **Interventions.** One speaker's words with no silence of 0.5 s or more
   between them: under 1 s, 1 to 2 s, longer.
6. **The diarizer's part.** At the middle of each reference word (± 0.25 s),
   the turns the worker was given hold its paired voice (_own turn_),
   another voice only, or none. A word missed or given to a wrong voice
   without an own turn is the diarizer's: DiCoW is never asked for it. With
   an own turn, it is DiCoW's.

Limits, known beforehand. A speaker the diarizer split in two keeps one
voice, so the other half's words count as _wrong voice_, on the diarizer's
account. The reference's word times come from an alignment and are least
sure in overlaps. The 0.5, 1 s and 0.25 s bounds are chosen, not tuned:
they stay as they are whatever the figures say.

## French: SUMM-RE, 31,704 words

The transcripts are those of the segment-start measure of the same night (the
worker at `ec5cd71`). tcpWER computed by this script: 17.29 % (`Q8_0`) and
17.55 % (`Q5_0`), the figures of ADR 067.

| Reference words (`Q8_0`) | Words  | Found  | Missed | Changed | Wrong voice | Found, `Q5_0` |
| ------------------------ | ------ | ------ | ------ | ------- | ----------- | ------------- |
| all                      | 31,704 | 87.2 % | 4.4 %  | 8.3 %   | 0.1 %       | 86.9 %        |
| said alone               | 24,641 | 90.4 % | 2.9 %  | 6.7 %   | 0.0 %       | 90.2 %        |
| said over someone        | 7,063  | 76.1 % | 9.6 %  | 14.1 %  | 0.2 %       | 75.5 %        |
| interventions under 1 s  | 2,948  | 70.9 % | 11.9 % | 16.8 %  | 0.4 %       | 71.1 %        |
| — alone                  | 1,588  | 76.6 % | 8.1 %  | 14.9 %  | 0.4 %       | 77.0 %        |
| — over someone           | 1,360  | 64.3 % | 16.3 % | 19.0 %  | 0.4 %       | 64.3 %        |
| interventions 1 to 2 s   | 5,240  | 80.2 % | 7.3 %  | 12.4 %  | 0.1 %       | 80.1 %        |
| — alone                  | 3,480  | 85.5 % | 4.6 %  | 9.9 %   | 0.0 %       | 85.6 %        |
| — over someone           | 1,760  | 69.9 % | 12.6 % | 17.3 %  | 0.2 %       | 69.1 %        |
| longer                   | 23,516 | 90.8 % | 2.8 %  | 6.4 %   | 0.0 %       | 90.4 %        |

Invented words, per 100 reference words: 3.2 alone and 1.3 over someone in
`Q8_0`, 3.2 and 1.2 in `Q5_0`.

**The diarizer's part.** 99.2 % of the words have a turn of their own voice
(97.4 % over someone). Of the words missed or given to a wrong voice, 10.7 %
had none (17.7 % over someone; `Q5_0`: 10.4 % and 16.9 %): the rest is
DiCoW's. With an own turn, 77.5 % of the words said over someone are found.

**No cause found in the worker.** Of the words missed despite an own turn, 93 %
(`Q8_0`) fall inside a segment DiCoW wrote for that voice, so neither a
skipped window nor a lost segment took them: the model leaves them out.
Nothing was changed.

## English: AMI, 15,000 words

Four meetings, 1 h 32 min, the worker of `a240744`, the language detected.
**DiCoW was trained on AMI's train part: this checks the port in English, not
how DiCoW does on meetings it has never met.**

| tcpWER                         | Headset, `Q8_0` | Headset, `Q5_0` | Table, `Q8_0` |
| ------------------------------ | --------------- | --------------- | ------------- |
| Contractions made alike (`en`) | 17.41 %         | 17.46 %         | 23.99 %       |
| As written (`en-plain`)        | 30.62 %         | 30.49 %         | 35.66 %       |
| `en`, EN2002a                  | 18.39 %         | 18.50 %         | 24.42 %       |
| `en`, ES2004a                  | 13.26 %         | 13.19 %         | 25.36 %       |
| `en`, IS1009a                  | 26.50 %         | 26.50 %         | 18.55 %       |
| `en`, TS3003a                  | 11.75 %         | 11.79 %         | 25.44 %       |

The 13 points between the two counts are form, not hearing. IS1009a does
better on the table's microphone than on the headsets' mix; why was not
looked into.

What becomes of the words (`en`):

| Reference words         | Words  | Headset `Q8_0`: found | Missed | Changed | Wrong voice | Found, `Q5_0` | Table `Q8_0`: found |
| ----------------------- | ------ | --------------------- | ------ | ------- | ----------- | ------------- | ------------------- |
| all                     | 15,062 | 86.4 %                | 5.3 %  | 7.4 %   | 0.9 %       | 86.3 %        | 80.6 %              |
| said alone              | 10,570 | 91.3 %                | 2.8 %  | 5.0 %   | 0.9 %       | 91.3 %        | 86.6 %              |
| said over someone       | 4,492  | 74.7 %                | 11.3 % | 13.2 %  | 0.8 %       | 74.4 %        | 66.4 %              |
| interventions under 1 s | 864    | 59.0 %                | 20.5 % | 19.3 %  | 1.2 %       | 58.8 %        | 48.7 %              |
| — alone                 | 274    | 68.3 %                | 13.5 % | 17.2 %  | 1.1 %       | 68.3 %        | 62.0 %              |
| — over someone          | 590    | 54.8 %                | 23.7 % | 20.3 %  | 1.2 %       | 54.4 %        | 42.5 %              |
| interventions 1 to 2 s  | 1,065  | 76.7 %                | 10.4 % | 11.9 %  | 0.9 %       | 76.0 %        | 63.4 %              |
| — alone                 | 546    | 84.8 %                | 6.2 %  | 8.2 %   | 0.7 %       | 84.4 %        | 70.9 %              |
| — over someone          | 519    | 68.2 %                | 14.8 % | 15.8 %  | 1.2 %       | 67.1 %        | 55.5 %              |
| longer                  | 13,133 | 88.9 %                | 3.9 %  | 6.3 %   | 0.8 %       | 88.9 %        | 84.0 %              |

The pattern is French's: about nine words in ten said alone, three in four
said over someone. `Q5_0` stays within 0.3 pt of `Q8_0` over someone.

**The diarizer's part** is larger than in French: of the words missed or given
to a wrong voice, 39.6 % had no turn of their own (38.3 % over someone; on the
table, 34.8 % and 36.2 %).

### Beside the light transcription it replaced

Qwen3-ASR 1.7B through ADR 062's light path, same four headset mixes and same
turns; the speech stretches are the diarizer's turns where the app gives
Silero's. It gives no word times: a segment's time is shared evenly between
its words, which blurs its « wrong voice » and « invented » counts.

| Headset                         | DiCoW `Q8_0` | Qwen3-ASR 1.7B |
| ------------------------------- | ------------ | -------------- |
| tcpWER, contractions made alike | 17.41 %      | 30.97 %        |
| tcpWER, as written              | 30.62 %      | 33.89 %        |
| Found, said alone               | 91.3 %       | 85.8 %         |
| Found, said over someone        | 74.7 %       | 38.0 %         |
| Found, interventions under 1 s  | 59.0 %       | 28.0 %         |
| — over someone                  | 54.8 %       | 14.2 %         |

Most of the gap is where voices overlap: Qwen3-ASR leaves out 47.8 % of the
words said over someone, DiCoW 11.3 %. DiCoW knows AMI from its training, so
the size of the gap would not carry over as it is.
