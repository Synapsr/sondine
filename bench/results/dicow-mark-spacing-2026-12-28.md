# DiCoW: a space after a mark glued to the next word

2026-12-28, runner-mac-01 (M2, 16 GB). ADR 067, « A space after a mark ».

## The cause

« jeudi,on » and « client.Televan » were one word in about 0.5 % of the
transcript lines on the maintainer's Mac (67 of 12,355). They come from
DiCoW itself, not from the capitals and punctuation:

- the worker's raw `end`, before any readable pass, already holds them:
  « Vondra,vous », « faster,cheaper,consumer », « général.Il » in the bench's
  runs without words (`base-*.jsonl` of `dicow-vocabulary-prompt-2026-12-24.md`);
- invented sentences said by macOS `say` (Thomas, Amélie, Daniel, Samantha;
  18 requests, `Q8_0`, the worker of 0.29, under the shared DiCoW lock and
  `nice -n 10`) gave « Vendredi,on livre la version deux,lundi,on fait le
  bilan,mardi,on prépare la suite » and « Hello everyone,today we talk about
  sales,support,hiring »;
- the worker joins a token without a leading space to the word before it
  (`dtw_words`): DiCoW wrote ` jeudi` `,` `on`. The pass then keeps the word,
  as no letter changes.

## The rule

`spaceAfterMarks` (`packages/engines/src/mark-spacing.ts`), after the pass
on this Mac and on a DiCoW result a server sends. Script:
`apps/bench/src/asr/dicow-native/mark-spacing.ts`, on the outputs already on
disk.

## Measured

| Outputs (public unless said)                 | Requests | Lines | Spaces | Lines changed |
| -------------------------------------------- | -------: | ----: | -----: | ------------: |
| VoxPopuli French, cuts with a name           |      376 |   472 |     52 |            21 |
| VoxPopuli English                            |      141 |   146 |      7 |             3 |
| SUMM-RE, 16 slices of 5 min                  |       16 | 2,217 |      2 |             1 |
| SUMM-RE traces                               |      214 |   198 |      1 |             1 |
| SUMM-RE, 8 meetings, after the readable pass |        8 | 4,151 |      0 |             0 |
| FLEURS de, en, es, fr, it                    |      115 |   696 |      1 |             1 |
| ICSI, 3 meetings                             |        3 |   607 |      0 |             0 |
| Invented, `say` (above)                      |       18 |    18 |      8 |             2 |

- **Only a space.** In every changed result the old text is the new one
  less exactly the spaces counted; every other word keeps its text and times
  to the byte; a cut word's pieces start and end where it did, end to end.
  A result without a space to add is the same object.
- **Read by hand: 105 cuts, 0 wrong.** The 65 of the table, and the other
  distinct ones of the bench's runs with words on the same requests (40,
  deduplicated by request and word). Among them « Thiassene,Joseph »,
  « président,sortant,à », « honteuse.L'Union », « patients.Merci. »,
  « lui.Récemment,il », « Président.Bon,je », « ευχαριστώ.Τον ».
- **Left as they were**, by the rule: « U.S. », « ve...faire »,
  « conv...ça » (three dots), and the words of a segment whose text and
  timed words differ (the readable pass refuses those too,
  `tokens-mismatch`).
- **Japanese**: no output of the earlier FLEURS ja_jp run is left on disk;
  the unit tests cover Japanese and Chinese, which the rule never touches.

## Times

A word cut in two shares its time by its pieces' lengths in characters,
the mark counted with the piece before it, as the worker shares a token
that holds several words. The worker had each sub-token's DTW time, and a
cut there would be finer; doing it in the worker means two workers (C++ on
the Mac, `worker.py` on the Cloud) and a deploy, for a word or two in a
hundred lines.
