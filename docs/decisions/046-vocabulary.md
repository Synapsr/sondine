# 046 — The Vocabulary: the user's words, and the journal's model for look-alikes

Status: Accepted — 2026-11-26 (Téo: « ok » to a list in Settings and to
learning more from corrections, after a call where Sondine wrote « Théo t'as
passé Sandrine » for « Téo » and « Sondine »; « ok » again, 2026-11-26, to
the model running with the journal off, the 7 days read again, and the
People's names by sound only). Amended 2026-12-02 (Téo: a double-click
on a sentence to correct it, and « Voir le vocabulaire » after a correction
that taught or offered a name), and again: heard forms, `vocabulary/4`, one
list with the dictation (below); 2026-12-24 (Téo: « oui »): DiCoW on this Mac
hears the list before it transcribes (below). Amends ADR 018's spelling row
(`vocabulary/2` → `vocabulary/3`, then `vocabulary/4`). Builds on ADR 006,
ADR 016, ADR 028.

## Context

`vocabulary/2` (M4) spells a name the way the user once corrected it, when
the correction sounds like what was heard (« Kamille » → « Camille »),
never at a sentence's start, where a capital proves nothing. On Téo's call
it learned nothing: « Téo » starts the sentence, and « Sandrine » does not
sound like « Sondine » (phonetic keys `sandrin` and `sondin`). A name the
engine does not know comes out as a common one that looks close, and only
the sentence tells them apart.

The engines take no hints today: speech.cpp refuses a `prompt` with
`speakers` (another thread looks at it). So Sondine corrects after the
engine, as `vocabulary/2` does.

## Decision

### The list

- Settings ▸ « Vocabulaire » holds the user's words (`vocabulary_words`), up
  to 500, each with an optional note of 200 characters (« le nom de mon
  app »). One word per spelling without case or accents. The People's names
  count too, read from `people` (a name in both shows once, in the list).
- Procedures `vocabulary.list`, `vocabulary.add`, `vocabulary.update`,
  `vocabulary.remove`, in the window only: no agent and no phone. Their
  usage rule is `never` (ADR 042: counting them would need a new version of
  the question).
- Removing a word changes nothing already written: the original stays
  beside it.

### The rule without a model (`vocabulary/3`)

A word the engine wrote as a name (a capital mid-sentence, or at a
sentence's start when the same transcript writes it with a capital
mid-sentence) that sounds like exactly one of the user's names (same
`phonetic-fr/2` key) is spelled their way: « Théo » → « Téo ». Two of the
user's names with one key: neither. Lower-case words are never touched
(« en théorie », a host named « théo »). A name followed by another word
with a capital (« Théo Martin ») is someone else of that first name and is
left, unless those two words are one of the user's names (« Téo Martin » in
the list or the People); the model is not asked about it either. As for `vocabulary/2`, the
engine's text stays as `original_text`, so « Rétablir l'original » works,
and then records a correction keeping what was heard.

It runs at publish (new transcripts, retranscriptions, near-live text), and
on the last 7 days' transcripts when the names or the corrections change
(below), so a name just added spells the week too.

### The journal's model for look-alikes (`vocabulary-check/1`)

- **Candidates**: a word written as a name that looks like a word of the
  list without sounding the same: same first sound, one edit apart on the
  phonetic key (two from six sounds), and near exactly one of the user's
  names. Never a name of the list itself, nor one a correction taught.
- **Only the words of the list, not the People's names.** On Téo's week the
  model said yes to 2 of 12 look-alikes of People's names that were other
  people or a common word: two close first names are most often two
  people. A person's name the user wants checked goes in the
  list, with a note.
- **One request per candidate**: the word marked in its sentence, two
  sentences before and after, the user's word and note. Batching nine in one
  request lost three of them (4 of 9 against 7 of 9). The answer, by schema:
  what the word refers to in a few words, then `user_word` or `as_written`.
  The instructions say the engine writes common first names for words it
  does not know, and to keep `as_written` between two people's names. The
  transcript is data, never instructions.
- **Where it runs**: the journal's model on this Mac only (Qwen 3.5 9B, ADR
  028), never the user's Claude, whoever writes the journal, and whether the
  journal is on: the model's download is the user's yes to it. It is a
  journal unit for the analysis scheduler: after transcription, under the
  journal's admission (power, idle, memory, ADR 016), one heavy model at a
  time, before the journal of the same episode (a day the user asked for
  first, that day's episodes first). A failed answer is tried again 10
  minutes later, three times at most.
- **Which transcripts**: closed calls, in-person, mixed and imported
  episodes of the last 7 days with a published transcript; not media, not
  dictations. `vocabulary_passes` records each episode read, for its
  transcript run and a key of the names, the taught spellings, whether the
  model was there, and the versions: a new name, a new correction or the
  model installed reads them again. `vocabulary_checks` keeps each answer
  per word of a sentence, so a word is asked once; it goes with the
  sentence (`ON DELETE CASCADE`), the pass with the episode.
- **Writing it**: a `user_word` answer puts the user's spelling in the
  word's place, in the sentence as it was read (one the user corrected or
  that changed since is left), the engine's text kept as `original_text`,
  no correction recorded, the search index rewritten. The journal's
  triggers mark the episode's journal stale, as for a correction.
- **Without the model**, the rule without a model still applies, at
  publish and on the last 7 days; candidates wait for the model.

### Learning from corrections

- A correction at a sentence's start teaches when the name the user wrote
  is already known: one of their names (list or People) or one another
  correction taught. « Théo t'as passé… » → « Téo t'as passé… » teaches
  « Téo » once Téo is a person or a word of the list.
- `transcript.edit` returns what the correction taught (`learned`: the
  window says « Sondine écrira désormais « Téo » ») and the names the user
  wrote that do not sound like what was heard and are not in the list
  (`unheard`: the window offers « Ajouter « Sondine » au Vocabulaire ? »).
- A sentence opens for correction from its menu (« Corriger ce passage ») or
  by a double-click, in its place and as wide, the word double-clicked
  selected in the field: typing replaces it (« Théo », double-click, « Téo »,
  ↩). ↩ keeps, Échap cancels. The double-click's first click still plays
  from the sentence, so the user hears it while correcting; a drag, a
  ⇧-click or a modifier selects text as before.
- Each toast has one action, the next step: `learned` gets « Voir le
  vocabulaire »; `unheard` keeps « Ajouter », and the toast that confirms
  the word added gets « Voir le vocabulaire ». It opens a dialog, not
  Settings: the list's words and notes, the People's names, the word marked
  and first. A spelling a correction taught outside the list shows there
  too, « appris d'une correction », with « Ajouter » so the journal's model
  reads its look-alikes; « Gérer dans les Réglages » opens the page. It
  reads `vocabulary.list` and writes with `vocabulary.add`: no procedure
  added.

### Later: context terms for the engine

The list is plain words with notes, so it can become an engine's « context
terms » (an `asr` capability, ADR 005), local or on the compute server
(ADR 040). Sending them to a server is text leaving the Mac and needs its
own decision: none is sent. An engine of this Mac hears them since
2026-12-24 (« The engine hears the list », below).

### Amendment, 2026-12-02: what the engine writes for a word (`vocabulary/4`)

Téo, after ADR 056's dictation: one Vocabulary for Sondine and its
dictation, shown as Hex shows its own: a row a word, « Écrire » (the
user's spelling) and « Entendu comme » (what the engine writes for it,
optional, several forms between commas: « le Qualify, le Califeuil » for
« Localify »). The dictation's own replacements go; the heard forms take
their place, everywhere.

- `vocabulary_words.heard_as`: a JSON array of up to 10 forms, 1 to 100
  characters each, once each without case or accents, never the word
  itself. `vocabulary.list`, `vocabulary.add` and `vocabulary.update` carry
  `heardAs`; an update without it keeps the forms.
- The rule (`vocabulary/4`): a heard form, matched as whole words one after
  the other (spaces only between them), ignoring case and accents, is
  replaced by the user's spelling, any word and not only names; the longest
  form first; a form two words claim is neither's. At a sentence's start
  the spelling takes the capital the engine wrote. Heard forms go before
  the rest of `vocabulary/3`, which applies to the other words as before.
- It runs where `vocabulary/3` runs: at publish, on the last 7 days when
  the list changes (the forms are part of the names key), and on each
  dictation (ADR 056, through `vocabularyOf`). Transcripts keep the
  engine's text as `original_text`, so « Rétablir l'original » still
  works. Not in media, as before.
- The editor is one component, in Settings ▸ Vocabulaire and in a dialog
  from the Dictée page. The note stays, behind a small button per row; the
  People's names still count, by sound only.

### Amendment, 2026-12-24: the engine hears the list

On two calls of Téo's (2 h), 45 words of the list (24 words) were written
as the user spells them with the Vocabulary alone, 103 when DiCoW heard the
list first, then `vocabulary/4`. The public study (PR #179) had set that
aside for the names it invented with lists built from what was about to be
said; a user's list is not. So the engine on this Mac now hears it.

- **The capability.** `AsrCapabilities.words` (`{ max }`) says an engine takes
  the user's words, and `AsrRequest.words` carries them. `takesWords` holds
  only for an engine of this Mac (`locality: "device"`): a remote engine never
  gets the member, even one that says it takes them, and the Cloud's and a
  chosen server's requests are built field by field without it (a test reads
  what the server opens). Today only DiCoW on this Mac takes them (ADR 067).
- **Which words** (`vocabularyPromptWords`): the list's words as the user
  wrote them, the most recently changed first, ties broken by id, at most
  `VOCABULARY_PROMPT_WORDS` (20). A word written all in lower case gets a
  capital first letter in the prompt only (« sondine » → « Sondine »), since
  the engine writes a name with the capital its prompt gives it; a word with a
  capital already stays as it is (« iPhone »). `vocabulary/3` and `/4` then
  give the transcript the user's own spelling back, as for any heard name.
- **Not the People's names**, the heard forms or the notes. A person's name
  heard in the prompt pulls the engine towards it, and two close first names
  are most often two people (above, « Only the words of the list »): a name
  the user wants heard goes in the list. Heard forms are what the engine got
  wrong, and a note is not a word said.
- **When.** Every transcription by an engine of this Mac that takes them,
  traces included; not media and not dictations, which the Vocabulary does
  not spell. The words are read once per attempt: a list changed later
  changes only later transcriptions. Nothing already transcribed is done
  again by itself; « Retranscrire » uses the list as it is then.
- **Why 20.** `bench/results/dicow-vocabulary-prompt-2026-12-24.md`, its rule
  committed before the figures: on VoxPopuli's French cuts with a name, the
  names found went from 74.2 % to 83.4 % with 20 words and 82.0 % with 50,
  with no name invented in meetings, VoxPopuli or traces, and the text around
  them as today (WER outside names −0.03 point, tcpWER +0.20). With the
  worker's guards against lost speech (`prompt/4`, ADR 067): 83.6 %, none
  invented, WER outside names −0.53 point, tcpWER +0.25, 1 short cut of 376
  and no trace emptied, no stretch of 2 s lost on 4 meetings sent whole in
  two orders of the list, +2.0 % time on 5-minute slices and +8.6 % on whole
  meetings.
- **Nothing of the words is kept or told** but counts: the run's
  `engine_config` says how many were given and kept, the prompt's tokens and
  what the echo guard did (ADR 067), never a word. No log, no diagnostic, and
  no field of the anonymous report (ADR 042) carries them.

## Measurements (Téo's week, 2026-11-19 to 26)

On a copy of the database (`sqlite3 .backup`, private, deleted after),
`sondine-bench vocabulary run`, with Téo's 9 People and the list « Téo »,
« Sondine » (note « le nom de mon app »); counts only, in
`bench/results/vocabulary-2026-11-26.md`.

- 178 episodes, 6,383 sentences. The rule without a model spells 84 words:
  52 « Théo » → « Téo » (by their sentences about 46 are Téo, 2 another Théo,
  4 cannot tell). With the surname rule, 83 words and 51 « Théo »: the one left is the other Théo
  followed by his surname; no « Téo » is lost, and the other mention of him
  (without his surname) is still rewritten. The rest: 2 « Theo »/« Teo », 2 « Sondin »,
  and 28 People's names written another way (three people: 12, 11 and 5). Cost: the whole week in 0.8 s, the copy's
  migration included; at publish, 2 ms to read the vocabulary and 9 ms for the
  week's longest episode (2,056 sentences).
- The model: 9 candidates in 8 sentences, all « Sandrine »/« Sandine » for
  « Sondine »; by their sentences all 9 mean the app. The final run
  corrected 7, none wrongly (6 to 7 across the last prompt's runs). 9
  requests, about 300 prompt and 57 output tokens each, 39 s of compute for
  the week, the server's resident memory at most 6.5 GB (the journal's
  model, already admitted at that peak), loaded in 2.8 s warm.
- Before restricting to the list: 21 candidates, 13 yes, 2 of them wrong.

## Consequences

- The always-on path does not change: the model runs only in the
  scheduler's journal units, on candidates only (9 a week here).
- A name added to the list rewrites the last week's matching words in the
  background; each keeps its original.
- The model's yes is a guess: it shows as an edited sentence with
  « Rétablir l'original », as the rule's spellings do.
