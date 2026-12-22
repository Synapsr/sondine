# DiCoW when one person speaks

DiCoW is built for conversations. Does it hold when one person speaks alone,
against engines that know nothing of voices?

## Setup

- Multilingual LibriSpeech's test parts (CC BY 4.0, revision `2e83e61`): for
  each language ten readers, about two minutes each, one reader a file, 88 min
  in all (`apps/bench/src/asr/dicow-native/single-voice.py`).
- Each engine with the product's diarizer, and the language left to it. DiCoW
  `Q5_0` native; Parakeet v3 and Qwen3-ASR 1.7B through ADR 062's light path,
  the speech stretches being the diarizer's turns where the app gives
  Silero's.
- Word error rate, voices ignored; case and punctuation out, apostrophes and
  hyphens split words, numbers left as written. The books are old ones, and
  their spelling counts against every engine.

## Results

| WER                      | Words | DiCoW `Q5_0` | Parakeet v3 | Qwen3-ASR 1.7B |
| ------------------------ | ----- | ------------ | ----------- | -------------- |
| French                   | 3,537 | **5.48 %**   | 11.20 %     | 8.00 %         |
| German                   | 3,054 | **6.02 %**   | 8.84 %      | 7.07 %         |
| Spanish                  | 3,251 | **3.66 %**   | 5.51 %      | 5.08 %         |
| Italian                  | 2,707 | **14.89 %**  | 15.11 %     | 16.14 %        |
| Italian without `it-428` |       | **10.60 %**  | 13.32 %     | 14.85 %        |

DiCoW has the fewest errors in the four languages. Every engine gave one
voice to every file. Ten readers a language is few: a single one moves a
figure by several points, as Italian shows.

## One file translated instead of transcribed

`it-428` reads Dante. DiCoW took it for English and wrote an English
translation of it: 82.6 % of errors, against 43.5 % and 36.6 %. It is one file
of forty; the other nine Italian files were heard as Italian.

The worker chooses the language once, on the one 30 s window where the voices
speak most, and keeps it for the whole request. When that choice is wrong, the
whole conversation comes out in another language, fluent and with nothing that
says so. The request may carry a `language`, which skips the choice. Nothing
was changed here; a cheap guard to measure would be to take the choice on
several windows, or to ask when its probability is low.

Speeds are left out: another user's rendering shared the GPU.
