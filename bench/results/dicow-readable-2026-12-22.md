# DiCoW: is its text readable?

DiCoW (ADR 067) often writes without capitals, without punctuation, and with
contractions taken apart (« paul is signature »). Our scores never showed it:
`fr-norm/1` and tcpWER remove case and punctuation first. This method was
written and committed before any figure of it was read; the figures come
under it.

## Data

| Corpus                                   | Language           | Licence      | Reference            | Part                          |
| ---------------------------------------- | ------------------ | ------------ | -------------------- | ----------------------------- |
| FLEURS, development                      | en, fr, de, es, it | CC-BY-4.0    | cased, punctuated    | tunes, 6 min a language       |
| FLEURS, test                             | en, fr, de, es, it | CC-BY-4.0    | cased, punctuated    | checks, 25 min a language     |
| ICSI, Bmr021                             | en                 | CC BY 4.0    | cased, punctuated    | tunes, minutes 3 to 15        |
| ICSI, Bmr013, Bmr018, Bro021             | en                 | CC BY 4.0    | cased, punctuated    | checks, minutes 3 to 15       |
| SUMM-RE test, the bench's eight meetings | fr                 | CC-BY-SA-4.0 | lower case, no marks | checks, words and voices only |

- FLEURS is read speech, one sentence a turn: the sentences are laid end to
  end as a conversation of two voices of about 75 s (`prepare-readable.py`),
  and the turns are the reference's. It holds almost no question.
- ICSI is real meetings, and is not in the list of DiCoW's training data;
  AMI is, so it is not used here. ICSI's turns are the diarizer's.
- French, German, Spanish and Italian have no cased conversation here: what
  is said of them is said of read speech.

## Method (`apps/bench/src/asr/dicow-native/score-readable.py`)

1. **Words.** Both sides made alike: case, punctuation, figures as words;
   Whisper's English rules in English (« isn't » and « is not » alike, every
   « 's » is « is »). WER per voice, tcpWER with the 5 s collar, words right.
   Fr-norm/1 stays SUMM-RE's normalizer.
2. **Bare segments.** Of the segments of three words or more, the share with
   no capital and no mark at all.
3. **Marks and capitals,** on the words found: precision, recall and F1 of
   the comma (`,` `;` `:`), the period (`.` `!` `…`), the question mark, and
   the capital that opens a word.
   Added after the tuning part was read, before the checking part: the marks
   out of place, for 1,000 words found: a sentence closed where the reference
   goes on, and a comma where it has no mark.
4. **English contractions and possessives,** when all their words are found:
   the share written in two words.
5. **Loops:** the guard's counts, and segments that repeat (gzip above 2.4,
   or the same words five times in a row).
6. **Times:** the middle of each word against the same word today.

A change is accepted when, on the checking part, WER and tcpWER rise by no
more than 0.2 point in any language, no loop is new, the times stay, and the
time spent rises by less than 5 %. Tuning reads the tuning part only.

## Where it comes from

The original weights in PyTorch (fp32, `BUT-FIT/DiCoW_v3_3_large` at
e4198692) write the same bare text on the clips compared, one or two a
language: word for word in English and German, with small differences of marks
in French, and barer than ours in Italian. So neither the conversion, nor the
quantization, nor our loop loses the marks. The published recipe trains on
texts passed through Whisper's normalizer (`train_text_norm: "whisper_nsf"`:
lower case, no marks, `'s` to `is`); that recipe is the turbo model's, the
large one's was not seen. The missing space (« Mary,is ») is in the model's
own tokens, at F16 too.

## Tried in the decoder, and refused (tuning part, Q5_0)

| Change                                         | What it gives                                                        | Why not                                                                |
| ---------------------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| A punctuated prompt                            | ICSI stays 99 % bare                                                 | French WER 7.10 → 8.71, words inserted; two more guard retries on ICSI |
| A capital forced at each segment's start       | ICSI 100 → 2.7 % bare                                                | almost no marks                                                        |
| Prompt, capitals, and marks favoured, together | period F1 76 in English, 93 in French; contractions 97 % still apart | on a short set, WER 20.36 → 21.33 in English, 8.57 → 9.21 in French    |
| Encoder blended 30 % towards whisper-large-v3  |                                                                      | French tcpWER 8.57 → 24.76                                             |

## Capitals and marks written afterwards (`sondine-readable`)

A small text model reads each voice's words once DiCoW is done
(`native/README.md`). Two sizes, in int8: `large` 279 MB, `small` 59 MB.
Every figure here is of the native module's own output.

Checking part, Q5_0. Capital, comma, period and question are F1; « cut » is
the sentences closed where the reference goes on, for 1,000 words found, and
in brackets those where it has no mark at all; « comma + » the commas where
it has none.

| Set         | Text      | WER / tcpWER  | Bare   | Capital | Comma | Period | Question | Cut         | Comma + |
| ----------- | --------- | ------------- | ------ | ------- | ----- | ------ | -------- | ----------- | ------- |
| ICSI, en    | DiCoW     | 7.86 / 7.96   | 100 %  | 0       | 0     | 0      | 0        | 0           | 0       |
|             | + `large` | same          | 3.4 %  | 76.5    | 41.9  | 56.3   | 39.7     | 50.6 (27.7) | 19.0    |
|             | + `small` | same          | 2.2 %  | 72.6    | 37.7  | 49.1   | 29.8     | 60.7 (37.3) | 23.9    |
| FLEURS, en  | DiCoW     | 13.40 / 13.52 | 100 %  | 0       | 0     | 0      |          | 0           | 0       |
|             | + `large` | same          | 0      | 83.8    | 72.7  | 88.2   |          | 10.5 (5.4)  | 10.8    |
|             | + `small` | same          | 0      | 78.1    | 55.6  | 76.2   |          | 25.7 (13.6) | 14.9    |
| FLEURS, fr  | DiCoW     | 8.90 / 8.96   | 88.2 % | 23.3    | 14.2  | 13.6   |          | 0.3 (0)     | 1.5     |
|             | + `large` | same          | 0      | 83.1    | 74.6  | 84.2   |          | 11.8 (5.9)  | 10.9    |
|             | + `small` | same          | 0      | 74.8    | 66.5  | 77.8   |          | 23.1 (11.5) | 8.6     |
| FLEURS, de  | DiCoW     | 5.62 / 5.66   | 90.3 % | 13.7    | 4.3   | 8.9    |          | 0           | 0.9     |
|             | + `large` | same          | 0      | 97.8    | 88.3  | 92.5   |          | 6.0 (1.3)   | 4.7     |
|             | + `small` | same          | 0      | 95.1    | 77.5  | 84.1   |          | 17.7 (6.0)  | 7.3     |
| FLEURS, es  | DiCoW     | 3.10 / 5.29   | 97.7 % | 0.8     | 0     | 3.0    |          | 0           | 0       |
|             | + `large` | same          | 0.8 %  | 80.7    | 73.1  | 81.7   |          | 14.2 (7.6)  | 6.6     |
|             | + `small` | same          | 0      | 73.2    | 65.0  | 71.4   |          | 29.4 (18.3) | 9.5     |
| FLEURS, it  | DiCoW     | 2.94 / 3.86   | 88.4 % | 16.2    | 5.9   | 15.9   |          | 0           | 0.4     |
|             | + `large` | same          | 0      | 84.3    | 70.8  | 87.8   |          | 10.9 (4.6)  | 10.4    |
|             | + `small` | same          | 0      | 78.2    | 64.4  | 79.3   |          | 22.6 (13.4) | 12.1    |
| SUMM-RE, fr | DiCoW     |               | 98.7 % |         |       |        |          |             |         |
|             | + `large` | same words    | 2.6 %  |         |       |        |          |             |         |
|             | + `small` | same words    | 2.7 %  |         |       |        |          |             |         |

- **The condition is met by both sizes:** no word, no word time and no loop
  differs, in any language.
- ICSI has 61 questions; FLEURS has none or one a language, so nothing is said of
  questions outside English. SUMM-RE's reference has neither case nor marks:
  the quality of the marks in French conversation is not measured. No output
  of Nemotron on these meetings was kept to compare with.
- **Silence that ends a sentence.** Set at 0.5 s first, and the checking part
  was read once with it: `large` cut 60.1 (32.4) on ICSI, period 56.0. It was
  then set at 1 s on the tuning part alone, where it cuts less for the same
  period F1 (ICSI: 46.4 → 37.5, F1 64.9 → 64.3), and the table is of 1 s. More
  segments stay bare for it (ICSI 1.1 → 3.4 %): the middles of sentences.
- The native module and the same model run in Python agree on all but 3 % of
  the words' marks on ICSI: the tokens are the same, ONNX Runtime's kernels
  differ, and close calls fall the other way. Scores are level.

### Cost (M2, 16 GB, CPU, 4 threads, other work running)

| Size    | Eight SUMM-RE meetings (2.63 h, 29,891 words), one process each | Longest meeting | Peak footprint |
| ------- | --------------------------------------------------------------- | --------------- | -------------- |
| `large` | 18.9 s                                                          | 3.3 s           | 735 MB         |
| `small` | 8.6 s                                                           | 1.5 s           | 154 MB         |

About 7 s for an hour of conversation with `large`, loading included, against
some 19 min for DiCoW (ADR 067): 0.6 %. It runs once DiCoW's process has
ended, so the peaks do not add up.

### Contractions and possessives

They stay apart: the module changes no word. In ICSI's reference (779,144
words) contractions are 42.6 for 1,000 words; « do not » for « don't » reads
well. An `'s` after a noun, which comes out as a wrong « paul is signature »,
is 0.95 for 1,000, « Robert's saying » included, where « is » is right. Too rare for a rule that would
change words: left as a known limit.

## Against Qwen3-ASR (ADR 062)

Same excerpts: ICSI's checking part, and six FLEURS clips a language. Qwen3-ASR
1.7B Q8_0 with the diarizer's voices; on FLEURS both are scored as one voice, as the
clips' two voices are many readers.

| Set        | Engine          | WER   | Capital | Comma | Period | Question | Cut         | Contractions apart |
| ---------- | --------------- | ----- | ------- | ----- | ------ | -------- | ----------- | ------------------ |
| ICSI, en   | DiCoW + `large` | 7.86  | 76.5    | 41.9  | 56.3   | 39.7     | 50.6 (27.7) | 100 %              |
|            | Qwen3-ASR       | 19.73 | 71.0    | 45.6  | 56.0   | 58.1     | 55.5 (23.4) | 1.7 %              |
| FLEURS, en | DiCoW + `large` | 17.47 | 85.5    | 79.1  | 87.9   |          | 11.9 (6.6)  | 100 %              |
|            | Qwen3-ASR       | 5.35  | 92.9    | 83.9  | 99.0   |          | 1.2 (0)     | 0                  |
| FLEURS, fr | DiCoW + `large` | 9.46  | 77.9    | 67.3  | 79.2   |          | 18.4 (9.2)  |                    |
|            | Qwen3-ASR       | 4.64  | 95.9    | 84.8  | 97.8   |          | 2.0 (1.0)   |                    |
| FLEURS, de | DiCoW + `large` | 6.71  | 97.4    | 90.5  | 96.0   |          | 3.1 (1.6)   |                    |
|            | Qwen3-ASR       | 1.75  | 98.9    | 93.2  | 96.1   |          | 4.5 (3.0)   |                    |
| FLEURS, es | DiCoW + `large` | 8.63  | 78.4    | 71.1  | 79.0   |          | 17.1 (10.3) |                    |
|            | Qwen3-ASR       | 2.59  | 92.8    | 87.9  | 96.2   |          | 3.3 (1.1)   |                    |
| FLEURS, it | DiCoW + `large` | 2.44  | 87.0    | 80.6  | 91.8   |          | 6.3 (1.6)   |                    |
|            | Qwen3-ASR       | 1.67  | 93.5    | 89.6  | 98.3   |          | 1.6 (0)     |                    |

Without the module, Qwen3-ASR's users would lose readability outright. With
it, English meetings read about as well, but for questions and contractions;
read speech, one voice at a time, stays better with Qwen3-ASR, in its marks
and in its words. The marks count only on the words each engine found.

## In the app (ADR 067)

The app runs `sondine-readable` with the `large` model after native DiCoW
(`packages/engines/src/dicow-native/readable.ts`), in Sondine Readable.app.
Measured on 2026-12-22 on an M2 of 16 GB with other work running, on DiCoW
`Q8_0`'s output of the eight meetings, one process each, loading included:

| Run                                                         | Load  | Per meeting (18 to 20.5 min) | 55 min, 10,076 words | Peak footprint |
| ----------------------------------------------------------- | ----- | ---------------------------- | -------------------- | -------------- |
| The release binary alone                                    | 4.5–6 | 1.8 to 5.1 s                 | 6.9 s                | 0.73–0.74 GB   |
| As core runs it (lowest priority, its checks, words mapped) | 4.5–6 | 2.4 to 4.6 s                 |                      |                |
| Sondine Readable.app, ad hoc, sandboxed, models folder      | 3.6   | 2.2 s (the longest)          | 3.5 s                | 0.74 GB        |

The 55 min request is three meetings laid end to end and cut at 55 min,
the longest request DiCoW takes. In every run the words and their times came
back unchanged; of the segments of three words or more, 2,834 had no capital
and no mark before, 75 after.
