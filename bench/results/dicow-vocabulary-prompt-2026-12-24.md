# DiCoW and the Vocabulary: the user's words as its prompt

The public study (`dicow-names-2026-12-23.md`, PR #179) set aside giving
DiCoW the list as its prompt (« A »). It gained 6.5 points of names but
invented 18 names an hour, with lists of 100 words, a quarter of them traps
that sound like the words spoken. A private trial on the maintainer's Mac,
with a real list of 24 words, did not behave like that list: on 2 calls (2 h),
45 words of the list were written with the Vocabulary as it is and 97 with A
then `vocabulary/4`. On 4 conversations where no word of the list was said
(88 min), A invented one: a ghost voice at the start of a noisy recording
that repeated one word of the list. So A is built, with guards, and this
report measures it on public data before any figure is read. The method, the
guards and the rule of choice below were committed before any figure.

## What is measured

The worker of this branch (`sondine-dicow-worker 2`, built by
`apps/desktop/scripts/dicow-worker.mjs`: whisper.cpp v1.8.3 and the patch of
`main`, unchanged, checked by its sha256). It runs outside any sandbox, one
request at a time, under the shared DiCoW lock and `nice -n 10`, `Q8_0`. The
words go in the `transcribe` message (`words`), never in the process's
arguments.

**The prompt** (`prompt/1`): `<|startofprev|>`, then each word with a space
before it, then `<|startoftranscript|>`. It is the same on every window
(`carry_initial_prompt`), with nothing of the window before
(`n_max_text_ctx` exactly the prompt's length). whisper.cpp keeps at most 223
tokens there and, past that, keeps the end of the prompt. The worker keeps
whole words instead, in the order given, until the next one does not fit; no
word after it is taken. At a temperature of 0.5 or more (the loop guard's
last tries), whisper.cpp decodes without a prompt, as it always does.

**The words** are given as core gives them: the Vocabulary's words as the
user wrote them, a word written all in lower case with a capital first
letter (« sondine » → « Sondine »), and a word that already has a capital
kept as it is (« iPhone »). Never the heard forms, the notes or the People's
names. The most recently changed word comes first, ties broken by id.

**The echo guard** (fixed here, before any figure). A line is « listed » when
it is made only of words of the prompt, matched whole and one after the
other, case and the punctuation around each word aside. « Sondine, Sondine ! »
holds 2; « Sondine et Localify » holds none. The listed lines of one voice,
each starting within 3 s of the end of the one before, form a group. A group
that holds 3 or more such words is decoded again without the prompt: that
voice, from 1 s before the group to 1 s after it. The lines this decoding
gives whose middle falls inside the group replace the group's lines. A word
said once or twice stays as DiCoW wrote it with the prompt. A real « x ! x !
x ! » shouted comes out as today, then `vocabulary/4` spells it. The worker
counts the stretches decoded again (`again`) and the lines they replaced
(`lines`). The loop guard works inside each window before this; a cut that
leaves one listed word is kept.

**Traces** (recordings under 1.5 s here) get no words in the app until this
measure says they may. They are measured with words here so that the rule
below can decide.

## Data

The public data of the earlier study, already cut, on `/Volumes/T7`. No
private name anywhere: the names are those of the recordings and of public
products.

- **Names spoken**: VoxPopuli French, test and validation (CC0), the 376 cuts
  that hold a name (1.29 h), names as the earlier study defined them.
- **Conversations, no listed word spoken**: SUMM-RE test (CC BY-SA 4.0, 8
  meetings, 16 slices of 5 minutes, 1.33 h, the diarizer's turns as the app
  gets them). Any word of a list that a reference holds is taken out of that
  request's list, so nothing listed is said.
- **Short traces**: 214 SUMM-RE turns under 1.5 s, one request each.
- **English**: VoxPopuli English test, the 141 cuts that hold a name (0.5 h).
- **Spanish**, if the FLEURS es_419 test already on the disk can be cut in
  time: base and the list of 50. Its names are FLEURS's words written with a
  capital mid-sentence and never in lower case in the split.

Since A has no setting to choose on half of the data, every figure is over
both halves.

## The lists

A user has one list for all their conversations. So for each language,
**one list**, fixed before any figure: a deterministic shuffle (seed
`vocabulary-prompt/1`) that alternates a public product's name and a name of
the VoxPopuli split of that language. The products are about 70
software and service names (« Kubernetes », « PostgreSQL », « Tailscale »,
« Doctolib »…), without any that is a common word in French or English
(« Notion », « Slack », « Vite »). Any word that a reference of the corpus
holds is taken out. Sizes **20, 50 and 100**, the smaller inside the larger.

- **VoxPopuli**: the cut's spoken names, then the fixed list without the
  words of that reference, up to the size; the request's words shuffled by
  its id, so the spoken names sit anywhere in the order. With 100 words the
  prompt can pass 223 tokens: the words past it are not given, which is what
  the app does.
- **Meetings and traces**: the fixed list, without the words of the
  request's reference.
- **The traps' list, a pessimistic bound and no more**: the earlier study's
  list of 100 per request (a quarter of words that sound like words spoken
  in that request), capitalised as it did. A user's list is not built from
  what they are about to say.
- **Order**: the list of 50 in reverse order, on VoxPopuli's first half and
  the meetings' first half, to see whether the order moves the result when
  the whole list fits.

## Measures

Against today (the same worker, no `words`) on the same requests.

- **Names found**: occurrences of a listed name in the reference that the
  output writes (case aside, accents counted), over the occurrences spoken.
- **Names invented**: occurrences of a listed word in the output beyond those
  in the reference. Per hour of meetings and of VoxPopuli, per 100 traces.
  Apart: those in the request's first 10 s, and those on a voice whose turns
  total under 10 s in the request (the trial's ghost voice was both).
- **The rest of the text**: WER outside the list's words (VoxPopuli),
  tcpWER (meetings, meeteval, 5 s collar), the words with the same voice as
  today, the median word start against the reference (meetings), the loop
  guard's events, the language chosen, and the echo guard's counts.
- **Cost**: time and peak memory with no list and the lists of 20, 50 and
  100, on the same 22 requests taking turns, two rounds.
- **Without words, the same output**: the new worker with no `words` against
  today's worker on every French request, member for member.

## prompt/1 failed; prompt/2, fixed before its figures

`prompt/1` (the words bare, one after the other) was measured first, as
above. It invented almost nothing, but it lost speech: on VoxPopuli, 15 of
376 cuts (20 words) and 19 (50 words) came out with under half of today's
words, most often the name that opens the sentence and nothing after it
(« Nistelrooy » for a 35-word sentence that opens with it, « Trump » for 22
words), or a short sentence never said. With 50 words, 15 of 214 traces came
out empty. The WER outside names rose by 2.0 points (20 words) and 3.9 (50),
over the bound of 0.5, so **no size of prompt/1 is eligible**. The meetings
lost nothing (tcpWER +0.06 and +0.18). Its figures are in the table below.

A guard on the rate of words (a voice's window under 0.5 word per second of
its speech decoded again without the prompt) was tried offline on those runs
and set aside: it caught 8 of the 15 cuts and would have decoded again about
one meeting window in five.

A bare list of names reads to the model as a list to go on with. One probe,
on VoxPopuli only with the list of 20, gave each word a comma and the last a
period (the words themselves carried them, so the echo guard did not apply):
4 cuts under half instead of 15, the WER outside names 10.26 % against 10.29 %
today, names found 83.4 % against 74.2 %. That figure was seen before this
section was written, so it decides nothing.

**prompt/2**, the worker's prompt from here: `<|startofprev|>`, each word
with a space before it and a comma after it, a period after the last
(« Sondine, Localify. »), then `<|startoftranscript|>`. The separator is
tokenized apart from the word; with it a word costs one token more, so fewer
fit in 223 tokens. Nothing else changes: the words, their order, the echo
guard, the data, the lists and the rule of choice above. Every condition is
run again with prompt/2 (the traps' list is dropped: inventions are not what
failed), and the check that the output without words is the same is run
again on this worker.

## The rule of choice

Over all French requests:

1. A size is **eligible** if, against today:
   - at most **+1 name invented per hour** of meetings;
   - WER outside names worse by at most **0.5 point**, tcpWER by at most
     **0.5 point**, the median word start moved by at most **10 ms**, at
     least **99 %** of words with the same voice, at most **+1 loop event**
     per hour, the language changed on at most **1 %** of requests;
   - at most **+15 %** of time on the meetings and **+100 MB** of memory.
2. **The cap N** the app gives is the largest eligible size that finds at
   least 1 point more names than the next smaller eligible one; below that,
   the smaller. If no size is eligible, the app gives no words.
3. **Traces** get words only if, with N words, at most **+1 trace in 100**
   has a name invented, beyond today.
4. **Worth it** only if N's names found are at least **3 points** above
   today. Otherwise the report says so, and the app should not ship it.

The traps' list, the reversed order, English and Spanish are reported and
decide nothing.
