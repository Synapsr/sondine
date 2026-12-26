# DiCoW and the Vocabulary: the user's words as its prompt

The public study (`dicow-names-2026-12-23.md`, PR #179) set aside giving
DiCoW the list as its prompt (« A »). It gained 6.5 points of names but
invented 18 names an hour, with lists of 100 words, a quarter of them traps
that sound like the words spoken. A private trial on the maintainer's Mac,
with a real list of 24 words, did not behave like that list: on 2 calls (2 h),
45 words of the list were written with the Vocabulary as it is and 97 with A
then `vocabulary/4` (103, counted again later the same way as the 45). On 4 conversations where no word of the list was said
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

## prompt/3: two more guards, fixed before their figures (2026-12-25)

The coordinating thread tried prompt/2 with 20 words on the maintainer's
recordings: names right 14 times instead of 7, none invented, but 2,846 words
instead of 3,012, nearly all from two recordings where one line covers a whole
stretch with almost nothing in it (a line of 26.3 s with 21 words where the
same stretch has about 110 without the list; a line of 13.1 s with 6 words
instead of 44). That is this report's « cuts under half ». A line of 4 s or
more under 1 word a second flagged both and nothing else on its 2,300 to 2,306
lines of calls with and without lists, 357 short lines without the list, and
139 lines of a noisy conversation with it. Of prompt/2's 4 cuts under half
here, 2 are such lines (« Au nom du Conseil. » for 16.5 s, « Je cite. » for 4.1
s); a third stops after the name (« Boutonnet, s'il vous plaît. », 3.5 s of a
16.5 s turn), the fourth is a cut of 1.5 s; its 4 emptied traces are voices
with no line.

**prompt/3** is prompt/2's prompt with two guards after the echo guard, both
only when the request had words, both decoding a voice again without the
prompt (as the echo guard does) and keeping the new text only when it holds
more text tokens than what it replaces:

- **Hollow line**: a line of 4 s or more with under 1.5 text tokens a second
  (Whisper's tokens of its text, so that a language written without spaces is
  counted too; the maintainer's two lines are about 0.8 and 0.46 words a
  second, near 1.1 and 0.6 tokens; today's French lines of 4 s or more on this
  data start at 2.0, but one at 0.58). Decoded again over the line's extent;
  the new lines whose middle falls inside replace it.
- **Thin voice**: a voice that speaks 0.3 s or more in its turns and gives no
  line, or that speaks 4 s or more and gives under 1 text token a second of
  its turns. Decoded again whole; its new lines replace all of the voice's.
  This widens the coordinating thread's « emptied voice » to the name that
  stops the voice, seen above. On today's output it flags no voice of the 55
  in meetings, 3 of the 376 VoxPopuli cuts and the 16 traces whose voice
  gives no line (corrected after the runs: a first count, written here
  before them, gave 3 or 4 meeting voices by matching the output's voices to
  the wrong speakers; the worker matches them right).

`end` counts them (`hollow`, `hollow_kept`, `thin`, `thin_kept`), and the
method becomes `prompt/3`.

**Measured** with 20 words, as above, on every French request, against
today: names found and invented, WER outside names, tcpWER, same voice, word
start, loops, language, the guards' counts, cuts under half and traces
emptied, and time and memory (`timing.py`, none and 20 words). Without words,
the same output member for member on the 606 requests. **Japanese**, written
without spaces: FLEURS ja_jp test (CC-BY-4.0), its first 120 utterances,
without words and with the first 20 words of the English list (products and
names): how often each guard fires, the character error rate, and the text
tokens a second of today's lines of 4 s or more.

**The rule**: prompt/3 with 20 words is kept if, against today, at most 1
more cut is under half, no more trace is emptied, the time on the meetings is
at most +15 %, and every bound of « The rule of choice » holds. Traces keep
the words only if no more trace is emptied than today; otherwise they get
none. In Japanese, a guard that fires on more than 1 utterance in 20 with the
words, or a character error rate worse by more than 1 point, is reported as a
limit of the guard for languages without spaces.

## prompt/4: speech no line covers, fixed before its figures (2026-12-25)

The coordinating thread replayed prompt/3 on the maintainer's recordings with
the list the app gives: the two known recordings came back (275 words against
266 without the list), 67 short recordings lost nothing, and 2 calls wrote
102 words of the list against 41. But on a conversation of 44 min with
several voices, two stretches of one voice (13.5 s, 56 words without the
list; 23.3 s, 91 words) had **no line at all** with the list, of any voice,
while that voice had lines before and after: no hollow line to flag, and the
voice is not thin over the whole request. prompt/2 had written 3 words for
the first; the list's order had changed between the two tries. This
report's measures did not see it: they count words per request, and its
meetings are slices of 5 minutes where the app sends up to 55.

**The likely cause**, in the patch's decoding loop (whisper.cpp
`whisper_full_with_state`): a voice's window whose first token is
`<|endoftext|>` is taken as the voice silent there and skipped whole (30 s);
and a window that ends on a single timestamp skips what is left of it, as
whisper.cpp always does. With the prompt, either can drop a stretch the
voice speaks in and leave no line. Changing that in the patch would change
the patch's sha256, which the dicow.cpp repository publishes apart, and its
output without words; the guard below looks at the result instead, whatever
the cause, and touches nothing without words.

**prompt/4** is prompt/3 with its thin-voice guard replaced:

- **Uncovered speech**: for each voice, its turns joined across silences of
  0.5 s or less, minus the extent of its lines. Each stretch left of 2 s or
  more, or of 0.3 s or more when the voice has no line at all, is decoded
  again without the prompt over its extent, and the lines it gives whose
  middle falls inside are **added**: nothing is replaced. It runs after the
  echo and the hollow-line guards. The 0.3 s keep the emptied traces, which
  the thin voice caught. Its other half, a voice under 1 text token a
  second, was for the name that stops the voice, which leaves its turns
  uncovered: so it goes.
- **Chosen on the output without words**: today's lines leave, in the 16
  meeting slices (1.33 h), 2 stretches of 2 s or more uncovered and none of
  3 s (joined across 0.5 s; 10 and 2 across 1 s), 3 in the 376 VoxPopuli
  cuts, and none in the first whole meeting (20 min). On prompt/2's output it
  flags 2 of its 4 cuts under half (the name and nothing after, 12.98 s and
  5.28 s) and its 4 emptied traces; the hollow line takes a third, the cut of
  1.5 s stays.

`end` counts `uncovered` (stretches decoded again) and `uncovered_added`
(those that gave a line) in place of `thin` and `thin_kept`; the method
becomes `prompt/4`.

**The loss, measured directly** from here: for each request, the stretches
of 2 s or more that the lines without words cover (any voice) and no line
with words covers, their length and the words without words whose middle
falls inside (`uncovered.py`). On the meeting slices, VoxPopuli and traces,
for prompt/3 and prompt/4.

**Whole meetings**: 4 SUMM-RE test meetings sent whole (007a_ECRH, 012c_EBPZ,
013c_EAPD, 024c_EBPH, 1.34 h, the diarizer's turns as the app gets them),
without words and with the fixed French list's first 20 words not said in
the meeting, in that order (`a`) and reversed (`b`), with prompt/3 and
prompt/4: the loss, the words, the listed words written (all invented: none
is said), the guards' counts, the time.

**The rule**: prompt/4 with 20 words is kept if, against today:
**no stretch of 3 s or more is lost** anywhere (slices, VoxPopuli, traces,
whole meetings in both orders); at most 1 more cut under half and no more
trace emptied; at most +15 % time on the meetings (`timing.py`); and every
bound of « The rule of choice ». Without words, the same output member for
member on the 606 French requests.

## Results

Run on runner-mac-01 (M2, 16 GB), 2026-12-24 and 25, load 2 to 3 besides
these runs, under the DiCoW lock. All French requests: 16 meeting slices
(1.33 h), 376 VoxPopuli cuts with a name (1.29 h), 214 traces. « Today » is
the same worker without words.

**Without words, the same output.** The four workers (`prompt/1`'s to
`prompt/4`'s) against the earlier study's worker: the 606 French requests are
the same member for member (time aside), and the 141 English ones with the
first two.

| Prompt, words  | Names found (VoxPopuli) | Invented: meetings, VoxPopuli, traces | WER outside names | tcpWER  | Cuts under half, traces emptied | Same voice | Loop events |
| -------------- | ----------------------- | ------------------------------------- | ----------------- | ------- | ------------------------------- | ---------- | ----------- |
| today          | 74.2 %                  | 0, 1, 0                               | 10.29 %           | 32.73 % | 0, 0                            | 100 %      | 0           |
| prompt/1, 20   | 82.3 %                  | 1, 0, 0                               | 12.29 %           | 32.79 % | 15, 3                           | 99.94 %    | 2           |
| prompt/1, 50   | 80.3 %                  | 0, 0, 0                               | 14.20 %           | 32.91 % | 19, 15                          | 99.95 %    | 0           |
| prompt/1, 100¹ | 80.2 %                  | 0, 1, 1                               | 12.56 %           | 32.89 % | 8, 13                           | 99.93 %    | 4           |
| prompt/2, 20   | 83.4 %                  | 0, 0, 0                               | 10.26 %           | 32.93 % | 4, 4                            | 99.94 %    | 0           |
| prompt/2, 50   | 82.0 %                  | 0, 1, 0                               | 10.33 %           | 32.96 % | 5, 6                            | 99.93 %    | 1           |
| prompt/2, 100² | 80.6 %                  | 0, 2, 0                               | 10.27 %           | 33.16 % | 3, 8                            | 99.91 %    | 2           |
| prompt/3, 20   | 83.7 %                  | 0, 0, 0                               | 9.83 %            | 32.98 % | 1, 0                            | 99.94 %    | 0           |
| prompt/4, 20   | 83.6 %                  | 0, 0, 0                               | 9.76 %            | 32.98 % | 1, 0                            | 99.94 %    | 0           |

¹ VoxPopuli: 328 of the 376 cuts (its batch stopped when the queue was cut
short once prompt/1 had failed); against today on the same 328, 73.7 % and
10.05 %. ² 68 words fit in 223 tokens on average, not 100.

- **Invented names** are the occurrences beyond the reference; « today »
  counts the same list's words in today's output. In the first 10 s of a
  request and on voices with under 10 s of speech: none with prompt/2 and 20
  words in meetings or traces (1 and 2 at the start of VoxPopuli cuts with 50
  and 100). The trial's ghost voice did not show on this data.
- **The median word start** stays at 40 ms in every condition; **the
  language** changed on no request.
- **The echo guard** decoded again 1 stretch in all these runs (prompt/1, 20,
  VoxPopuli, one line), with the output today's exactly. It was not tested on
  a ghost voice here: the public data has none.
- **Traces** with prompt/2 and 20 words: no name invented, but 4 of 214 come
  out empty where today wrote something (« ouais mais non », « non non non »,
  « on arrive », and « facile » for « ah si là »); the WER on traces rises from
  45.68 % to 47.01 %.

**prompt/3, 20 words** (2026-12-25). The guards decoded again 1 line of the
16 meeting slices (kept), 2 lines and 3 voices of the 376 VoxPopuli cuts (1
and 2 kept), and 18 trace voices of 214 (4 kept, the 4 traces prompt/2
emptied, now today's text exactly); the echo guard, none. Of prompt/2's 4
cuts under half, 3 are today's text again (« Au nom du Conseil… » by the
hollow line, « Boutonnet… » and « Je cite. » by the thin voice); the one
left is the cut of 1.5 s (« No me » for « et ma tessua non mais »). One trace
of 214 has under half of today's words (« Dawnay » for « dans le nez »,
today's 3 words), none is empty. No name invented anywhere, none in the
first 10 s or on a quiet voice; the median word start stays at 40 ms, no
language changed, no loop event; the meetings lost no word; the WER on
traces 46.75 % against 45.68 % today (47.01 % with prompt/2).

**prompt/4, 20 words** (2026-12-25 and 26). **The loss**: no stretch of 2 s
or more lost on the meeting slices, VoxPopuli or the traces, nor on the 4
whole meetings with either order of the list; prompt/3 lost none there
either, on this data, so it does not show the defect the coordinating thread
found. The uncovered-speech guard decoded again 2 stretches of the 16 meeting
slices (no line came out), 3 of the 376 VoxPopuli cuts (each gave lines) and
18 trace voices of 214 (4 gave lines: the 4 traces prompt/2 emptied, today's
text again), and none on the whole meetings; the echo guard none; the hollow
line as with prompt/3. On the 9 cases the guards were built for, the cut of
1.5 s and « Dawnay » stay; « Boutonnet… » and « Je cite… » come back by the
uncovered speech (39 of today's 39 words, and 12 of 20). The cuts and
traces under half are prompt/3's. **Whole meetings** (1.34 h): 15,773 and
15,803 words with the list in either order against 15,833 without, no word
of the list written (none is said), 1 hollow line kept in each. The text
with prompt/4 is prompt/3's there, the new guard having fired nowhere.

**Cost** (`timing.py`, prompt/2, 22 requests taking turns, two rounds, peak
memory of the worker): with 20 words, +3.8 % time on the meetings and −0.2 %
on VoxPopuli, 1,936 MB against 1,901 MB; with 50, +12.0 % and −2.9 %, 1,964
MB; with 100, +10.7 % and +8.7 %, 1,963 MB. The time in the queues above
(+15.2 % for 20 words on the meetings) ran beside other work and is not the
measure. **prompt/3** (`timing.py` again, the same 22 requests): with 20
words, +10.4 % time on the meetings and −2.0 % on VoxPopuli, 1,939 MB
against 1,905 MB; with 50, +21.9 % and +17.3 %; with 100, +12.4 % and +0.1 %.
On the meetings that is mostly the spread of the machine, not the guards:
the same slice without words took 60 s in one round and 108 s in the other,
and the guards decoded again one line of the two slices with 20 words.
**prompt/4** (`timing.py`): +2.0 % on the meetings and −6.7 % on VoxPopuli
with 20 words, 1,938 MB against 1,903 MB. **Whole meetings** (2 of them,
without words and with list `a` taking turns, none, a, a, none): +9.7 % on
007a_ECRH (20 min) and +7.1 % on 024c_EBPH (21 min), +8.6 % together; peak
memory within 20 MB. The whole meetings' own runs above, one after the
other, gave +20 % to +39 % for the same work and are not the measure.

**Order** (prompt/2, the list of 50 reversed, first halves): names 80.2 %
against 81.0 %, WER outside names 10.94 % against 11.12 %, 0 invented
against 1, meetings tcpWER 31.27 % against 31.58 %; the text changed on 33
of 177 cuts and all 8 meeting slices. The order moves single words, not the
result.

**English** (prompt/2, 50 words, VoxPopuli English's 141 cuts with a name):
names found 83.8 % against 72.9 % today, none invented, WER outside names
14.60 % against 15.78 %.

**Japanese** (prompt/3, FLEURS ja_jp's first 120 utterances, 0.4 h):
without words and with the first 20 words of the English list, no guard
fired on any utterance; the character error rate (punctuation and spaces
aside) is 5.52 % with the words against 6.26 % without, the text changed on
59 of 120, the language stayed Japanese on all. Today's 120 lines of 4 s or
more hold 2.2 to 5 text tokens a second (median 3.56): none under the hollow
line's 1.5. So the guard's threshold, counted in tokens, holds in a language
written without spaces, on read speech.

Spanish was not run: no time was left for cutting FLEURS. The traps' list
was dropped with prompt/1 (above).

## The rule, applied

1. **prompt/1**: no size eligible (WER outside names +2.0, +3.9 and +2.5
   points).
2. **prompt/2, 20**: eligible. 0 invented an hour in meetings; WER outside
   names −0.03 point; tcpWER +0.20; word start unchanged; 99.94 % same voice;
   no loop event; no language changed; +3.8 % time; +35 MB.
   **prompt/2, 50**: eligible (+1 loop event in 1.33 h, under +1 an hour;
   +12.0 % time; +63 MB). **prompt/2, 100**: tcpWER +0.43, eligible.
3. **N = 20**: 50 finds 1.4 points fewer names than 20, and 100 fewer still.
4. **Traces** get the words: with 20, no trace has a name invented.
5. **Worth it**: 83.4 % against 74.2 %, +9.2 points (at least 3).
6. **prompt/3, 20** (its own rule, above): kept. 1 cut under half against
   none today (at most 1 more); no trace emptied (none today), so **traces
   keep the words**; +10.4 % time on the meetings (at most +15 %), +34 MB;
   no name invented an hour in meetings; WER outside names −0.46 point;
   tcpWER +0.25; word start unchanged; 99.94 % same voice; no loop event; no
   language changed. Names found 83.7 % against 74.2 % (+9.5 points). In
   Japanese, no guard fired and the character error rate fell by 0.74 point:
   no limit to report.
7. **prompt/4, 20** (its own rule, above): kept. No stretch of 3 s or more
   lost (none of 2 s) on the slices, VoxPopuli, the traces and the 4 whole
   meetings in both orders; 1 cut under half and no trace emptied; +2.0 %
   time on the meetings, +8.6 % on whole meetings, +35 MB; none invented;
   WER outside names −0.53 point; tcpWER +0.25; word start unchanged;
   99.94 % same voice; no loop event; no language changed; without words
   the same output on the 606 requests. Names found 83.6 % against 74.2 %.
   The app's worker is prompt/4, with N = 20.

## What is fragile

- prompt/2 was written after prompt/1's figures were read, and its one probe
  (VoxPopuli, 20 words) before its section was committed; every other figure
  of prompt/2 came after. prompt/3's guards were set after prompt/2's cuts
  and the maintainer's two lines were seen, and its section committed before
  any figure of prompt/3 but a check of the 9 cases it was built for.
- 20 words of a list: a user with more words gives the engine only the 20
  last changed; the others are still spelled by `vocabulary/3` and `/4`
  after it.
- Names found are measured on VoxPopuli's speeches, one voice reading a
  name; meetings have no listed name said, so they measure only harm.
- With prompt/3, 1 cut of 1.5 s and 1 trace in 214 keep under half of what
  they said; the thin-voice guard decodes again 18 traces in 214 to keep 4,
  each a second decoding of a short request.
- The time is measured on 2 meeting slices whose own time, without words,
  moved by 80 % from one round to the other; +10.4 % is near the bound.
- Japanese is read speech, one voice: the hollow line was not seen there,
  so the guard's tokens a second are checked against false alarms only.
  It was measured with prompt/3; prompt/4's uncovered speech counts
  seconds, not tokens, and was not run in Japanese.
- The echo guard is built and tested without a model, and ran once here.
- The uncovered-speech guard was chosen on the maintainer's 44-minute case
  and prompt/2's cuts: the public data, slices or whole meetings, never
  shows a stretch lost with prompt/3. Whether it takes back the 13.5 s and
  23.3 s of that case is for the coordinating thread's replay to say.
- Its 2 s let a shorter stretch go; today's lines leave none of 2 s
  uncovered on the whole meetings, so a lower threshold would cost little,
  but nothing here measured what it would take back.
