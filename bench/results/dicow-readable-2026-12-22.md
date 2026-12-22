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
