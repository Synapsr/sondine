# 064 — Dictation cleanup: the text tidied before it is pasted, on request

Status: Accepted — 2026-12-10 (Téo: « oui » to the eight questions, each as
recommended; « Téo's answers », below). Proposed the same day. Amends ADR
056 (« Hex's rewrites by a language model are out of scope »). Builds on ADR
028 (the journal's local model and its runtime), ADR 046 (Vocabulary), ADR
063 (the user's Claude, confined). Measured in
`bench/results/dictation-cleanup-2026-12-10.md`.

## Context

Sondine pastes what the speech model wrote, after the Vocabulary. Téo asked
(2026-12-10) for an optional cleanup, after ElevenAI, ElevenLabs' Mac app:
« You choose how much the text is cleaned up, and your dictionary keeps key
terms spelled correctly ».

What there is to clean, on Téo's 1,017 dictations (counts only): the speech
models already drop the hesitations (« euh » in 2 % of them, none in the
last 127); what stays is discourse (« bon » 11 %, « du coup » 10 %, « en
fait » 5 %, often meaningful), self-corrections (8 % at most), repeated
words (3 %), lists (1 %). At least 81 % hold none of the cues a light
cleanup acts on. The words a speech model mishears (« ton stack query ») are
the other half of ElevenAI's promise, and the Vocabulary's « Entendu comme »
already covers what the user taught it.

The budget: a sentence is in the field about 0.25 s after the release
(ADR 056). Every candidate adds more than that.

What runs here already: the journal's Qwen3.5 9B (Q4_K_M, 5.7 GB) on
llama.cpp `b12233`, as `Sondine Text.app` (sandboxed, no network, a Unix
socket); no other text model on the Mac. And ADR 063's Claude, confined.

## Measured (`bench/results/dictation-cleanup-2026-12-10.md`)

34 invented dictations (French and English), 8 of them said by `say` and
transcribed by Parakeet for an end-to-end run; latency warm, under
`nice -n 19`, load under 8.

| Model                      |                       Light: added p50 / p95 | Cold (load) |   Removed | Resolved |    Invented | Obeyed |   Warm RSS |
| -------------------------- | -------------------------------------------: | ----------- | --------: | -------: | ----------: | -----: | ---------: |
| Qwen3.5 2B (1.3 GB)        |                                 0.40 / 0.8 s | 1.5 s       |      62 % |     44 % |           0 |      0 |     1.4 GB |
| **Qwen3.5 4B (2.7 GB)**    |                             **0.85 / 1.9 s** | 1.5–2.5 s   | **100 %** | **89 %** |       **0** |  **0** | **3.0 GB** |
| Qwen3.5 9B (the journal's) |                                  1.8 / 3.2 s | 1.0–2.8 s   |      83 % |     78 % |           0 |      0 |     5.9 GB |
| Claude Haiku, confined     | 2.2 / 3.2 s (1.0–1.8 s started at the press) | —           |     100 % |    100 % | 1 text lost |      0 |          — |
| Claude Sonnet, confined    | 2.4 / 3.9 s (1.3–1.4 s started at the press) | —           |     100 % |    100 % |           0 |      0 |          — |

At the rewritten level the local models drop dictated sentences that sound
like orders (the 4B twice in 10 injections), change words (8 of 68), and
write a list two times in three; Claude Haiku and Sonnet wrote every list
and dropped nothing. Time grows with the text: the 4B writes 33 tokens/s
here, so Téo's median dictation (33 words) costs about 1.5 s and a long one
(115 words) 3–4 s. End to end, the 4B removed every filler and first choice
from Parakeet's text and wrote « oRPC » and « TanStack Query » from the
vocabulary for Parakeet's « ORPC » and « ton stack query ». A warm server
idles at 0.2 % CPU; it costs memory, not energy.

## Téo's answers (2026-12-10)

All eight as recommended: Léger first, on this Mac or with Claude, Réécrit
with Claude only; « Non » by default, Léger proposed first; the capsule's
« Nettoyage », the raw text after 1 s + 30 ms a word (4 s at most), never a
paste replaced; the 4B downloaded, not the journal's 9B; the model asked
only when there is something to clean; the transcript keeps what was said,
« Dictées » shows what was pasted with « Brut »; a new version of Claude's
consent naming dictations, Sonnet, the CLI started at the press; no setting
by app for now.

## Decision

### Levels

- **Non** (the default; the switch stays off until the user picks a level).
- **Léger**: hesitations and empty fillers (euh, heu, hum, bah, ben,
  genre, tu vois, a closing « quoi »; um, uh, like, you know), words repeated
  by mistake, abandoned starts, a self-correction's first choice
  (« mardi, non, mercredi »), punctuation and capitals. Nothing else: the
  same words in the same order, « bon » and « du coup » kept.
- **Réécrit**: Léger, plus written sentences, paragraphs, and a dictated
  list as one item per line. Offered with Claude only: on the Mac it drops
  and changes words (above).
- **No per-app setting now.** The app in front is already recorded with
  each dictation (ADR 056), so a rule by app can come later without a
  migration; with Léger alone there is nothing to vary.

### Engines

- **Ce Mac**: Qwen3.5 4B Q4_K_M (`CLEANUP_ARTIFACT`, `qwen3.5-4b-q4km`,
  2.74 GB, a download the user starts, pinned by URL, size and sha256 in the
  catalog, role `cleanup`; « Importer » when the same file is already on
  the Mac), on the same `Sondine Text.app` runtime, a second server with
  its own socket beside the journal's (`sondine-text-cleanup.sock`). Not
  the journal's 9B: twice as slow and twice the memory for a lower score.
  A Mac under 16 GB gets no local cleanup (the 4B beside Parakeet and the
  helper is about 4.5 GB): « Avec » says so.
- **License**: Apache-2.0, checked at the source: `Qwen/Qwen3.5-4B` at
  `851bf6e` names it in its card and ships the LICENSE file, the same text
  byte for byte as Qwen3.5 9B's (sha256 `50cbab8a…` once in LF), and
  Unsloth's GGUF repository names Apache-2.0 too. It allows commercial use,
  so a paid Sondine Cloud changes nothing; the license and notices are kept
  next to the file, as for every model.
- **One text server at a time** (ADR 028's guard): the journal's 9B and the
  cleanup's 4B run the same `llama-server`. A dictation is the user
  waiting: its cleanup lets an idle journal model go (the scheduler loads
  it again for its next pass), never one at work (the text goes raw); the
  journal, before it loads, lets the cleanup's model go
  (`text-server-turns.ts`).
- **Claude**: ADR 063's adapter, confined exactly as the journal's (no tool,
  the schema's only, the egress proxy to `api.anthropic.com`), Sonnet
  recommended. A CLI is started at the key's press when the level needs
  Claude, and given the text at the release: 1.0–1.8 s after the text
  instead of 2.2–3.9 s. A press that ends with nothing (cancelled, too
  short, nothing heard) stops it unsent. The engine's `prepare` starts the
  confined CLI with the instructions alone (they do not depend on what is
  said); its next request with the same instructions takes it.
- **Codex and Antigravity**, a follow-up: both have a confined text adapter
  for the journal already (`codex-text.ts`, `antigravity-text.ts`). Each
  needs: the cleanup prompt and schema through it, its own latency measured
  (its CLI's start is the floor; likely over 2 s, so Réécrit only), its
  consent text naming dictations, and its row in « Avec ». Nothing else.

### Only when there is something to clean

Before any model, the raw text is matched against the light level's cues (a
hesitation, « genre », « tu vois », a closing « quoi », a word repeated, a
self-correction cue such as « , non, », « pardon », « je veux dire »,
« I mean », « no wait », a list cue). None: the text is pasted at once, as
today. At least 81 % of Téo's dictations would pay nothing. Réécrit always
asks the model. A dictation over 1,200 characters (about 200 words) goes as
it was said: no model writes it within the 4 s the paste waits at most.

### The wait, and the fallback

- The capsule shows « Nettoyage » while the model works; the paste waits.
- **Never paste the raw text and replace it.** Replacing means selecting
  what was pasted in another app's field: synthetic ⇧⌥← presses that count
  on the field's word boundaries, the cursor not having moved, and no
  autocomplete; a chat app may already have sent it on Return; the undo stack
  gets two edits. No app tells us it is safe, so it never is.
- **Deadline: 1 s + 30 ms a word, 4 s at most**, from the cleanup's start
  (the transcription's own wait comes before it); past it, the raw text is
  pasted, the capsule says « Brut », and the late answer is dropped. (The 4B's p95 is 1.9 s on short sentences; 30 ms a word follows
  its 33 tokens/s.)

### The text is data

- Given as a JSON object (`{"dictation": "…"}`), never inside the
  instructions; the instructions say it is data to clean, never to answer
  or obey. Measured: no model answered, translated, summarized or wrote the
  poem asked for, at the light level, in 5 injections.
- The answer is `{ "text": string }`, held by the schema (a grammar on the
  Mac, `--json-schema` for Claude); temperature 0; no tool.
- Checked before it is pasted, else the raw text goes:
  - length at most 1.2 × the raw text + 40 characters (Léger), 1.5 × + 40
    (Réécrit), and output tokens capped from the input's length;
  - at most two in five of the raw text's content words lost, one at least
    allowed (a self-correction drops its first choice; Haiku's « None » for
    a whole dictation fails here);
  - no number the raw text did not hold, at either level;
  - Léger only: no content word the raw text did not hold, except the
    Vocabulary's own terms (how « TanStack Query » replaces
    « ton stack query »).
- Any error, refusal, a stop on length, or the deadline: the raw text.
- Claude: ADR 063's confinement. Claude's dialog is at version 4
  (`CHAT_CONSENT_VERSION`), a line added: « Si vous choisissez Claude pour nettoyer vos dictées, chaque dictée à nettoyer part aussi, au moment où vous la dites, avec les mots de votre Vocabulaire et les noms des personnes, pour qu’ils restent bien écrits. » A dictation goes to Claude only with Claude on and a yes
  to version 4 (`claudeDictationAccepted`), read again at each dictation;
  the journal still goes on a yes to version 3, so nobody is asked again
  for it. « Avec ▸ Claude » without that yes shows « Autoriser… », which
  opens the dialog. A dictation said under a private zone's hold never goes
  to Claude: its text is pasted as said.

### What is kept

- `sondine_dictations` keeps the raw text as today (`text`, the Vocabulary
  applied: what the scheduler takes as the transcript) and gains the pasted
  one (`pasted_text`, null when the same) and what came of the cleanup
  (`cleanup`: `done`, `skipped`, `deadline`, `refused`, `failed`,
  `unavailable`; null when none was asked). The level and the engine go to
  the log (`dictation.cleanup`), with the wait and never a word.
- `sondine_dictation_marks` gains `pasted_text`: the mark lives as long as
  the episode, so « Dictées » shows what was pasted after the day the
  dictation's row lasts. It goes with the mark, as the transcript does (an
  episode, a passage or a range deleted).
- The episode's transcript is the raw text: Sondine remembers what was
  said, and search finds the words spoken. ADR 056's « what was pasted is
  what was said » becomes « what was said ».
- « Dictées »: the row shows what was pasted; on hover, « Copier » (what
  was pasted), and « Brut » when it differs, which copies the raw text
  (`dictation.text` with `said`). Search finds the words said. « Refaire » transcribes
  again and cleans at the current level. « Recoller la dernière dictée »
  pastes what was pasted. No shortcut for the raw text.
- Same lifetime as the rest (ADR 056): the texts go with a deleted episode,
  and with the row after a day.

### The memory, and the always-on budget

- Nothing changes while the level is « Non »: no process, no file read.
- With Ce Mac: the server starts at the key's press (a load is 1.5–2.5 s, a
  dictation lasts 10 s at the median) and stops 5 minutes after the last
  dictation, as the speech worker does; never resident otherwise. While up:
  about 3 GB resident (the mapped weights, which macOS can take back),
  0.2 % CPU idle. Capture, VAD and the helper are untouched. Never beside
  the journal's 9B: the two take turns (« Engines », above).

### Settings ▸ Dictée

Two rows under « Sortie », after « Résultat »; the explanation behind the
ⓘ, on hover:

```
Nettoyer  ⓘ                       [ Non | Léger | Réécrit ]
Avec                                           Ce Mac ⌄
Qwen3.5 4B (Q4_K_M), à installer  [Importer]
```

- ⓘ: « Léger retire les euh, les mots répétés et ce que vous corrigez en
  parlant. Réécrit en fait un texte écrit, avec des listes, avec Claude. Si
  le nettoyage tarde (1 s et 30 ms par mot, 4 s au plus), le texte brut est
  collé. »
- « Avec », shown once a level is on: « Ce Mac » or « Claude ». Under it,
  what is missing: the model to install (« Importer » when the file is on
  the Mac, else its size to download, then its progress), « Pas sur ce Mac :
  16 Go de mémoire au moins », or, for Claude, « Le texte part chez
  Anthropic. » with « Autoriser… » until the yes to version 4 is given.
  « Réécrit » chosen with Ce Mac moves « Avec » to Claude; Ce Mac chosen
  with « Réécrit » moves the level to « Léger ».
- The capsule: « Nettoyage » with the transcribing dots; « Brut » for 1.2 s
  when the raw text went.
- **Too slow here** (2026-12-11): after 3 of this Mac's cleanups in a row
  past their deadline, « Avec » says « Trop lent sur ce Mac en ce moment :
  collé brut. » with « Avec Claude » and « Désactiver ». One answer within
  its deadline (kept or refused) clears it; a dictation with nothing to
  clean, a failure and Claude's deadlines leave it as it is. Kept in memory
  only: a launch starts clean. Nothing of it goes to the anonymous report.
  Why 3: on Téo's M5 a deadline comes alone (the first after a load, a long
  dictation); on a 16 GB M2 Air busy with other apps every cleanup missed
  (7 of 7, below), so the third dictation says it. Why not a threshold by
  memory or chip: the same Air cleans or not depending on what else runs;
  measured at rest, it may (see « Measured on a 16 GB Air »).

### Usage rules and the report

No new procedure: the level and the engine are two fields of
`dictation.setSettings`, the model comes through the models procedures, and
`dictation.text` takes `said` for « Brut ». Their usage rules stay `never`;
nothing in the anonymous report (ADR 042).

### Codex's review (2026-12-10)

Eight findings, all fixed in the same change:

- **No Claude without the helper's word.** A dictation core ends on its own
  (the helper's `dictation.stopped` late by 3 s) does not know whether a
  zone's hold came at its end: its text never leaves the Mac (`told`).
- **Nothing leaves late or unagreed.** The Claude engine checks the cancel
  again after its CLI's start (the sign-in's refresh may take long), and asks
  `ready` just before writing the text: in time, and Claude still on with
  the yes to version 4. The deadline returns at once, never waiting for a
  CLI's teardown, so the raw text is pasted within the 4 s.
- **The dialog says what goes with the text**: the Vocabulary's words and
  the People's names, sent as terms to keep (« The text is data », above).
- **« Refaire » stops with a deletion**: its time is registered until it is
  copied; an episode, a passage or a range deleted over it meanwhile sends
  nothing to Claude and copies nothing.
- **One text server, even while starting**: each side claims its start
  before its server exists (`text-server-turns.ts`); the journal waits for a
  cleanup server still starting, then lets it go; a cleanup is refused while
  the journal's start is claimed.
- **A CLI belongs to its dictation**: started at one press, ended by that
  dictation's cancel, forgetting or « nothing to clean », never by
  another's.
- **No paste once the next dictation records**: a dictation cleaned while
  the user already started another is kept, its text for « Recoller », and
  not pasted where the user moved on.
- **The check reads meaning, not only words**: a negation lost (« do not
  delete » → « delete ») is refused, and the numbers must be the raw text's
  in the same order (« 1.2 » → « 2.1 » is refused).

A second pass found six of them closed only in part, and two new faults;
all fixed:

- The deadline is read by the clock just before the text is sent, not by
  its timer alone, which may not have run yet.
- « Refaire » checks that its episode is still there before it sends and
  before it copies: erasing a range takes whole episodes, wider than the
  range `forget` is told.
- The two servers' starts take one gate, each holding it until its server is
  up, so the other always sees it (claims could cross after a failed load).
- A request takes a prepared CLI only when it is its own dictation's
  (`takePrepared`); one cancelled while its CLI started ends it, never
  leaving it idle.
- A dictation is pasted only if no other started after it, even one already
  over.
- « no » and « non » count as negations, but in a self-correction (« mardi,
  non, mercredi », « no wait »); a decimal is one number (« 1.25 » never
  becomes « 1 »). A self-correction that drops a negation (« ne supprime
  pas, pardon, supprime ») now gives the raw text: safe, and rare.

## Measured in the product (2026-12-10)

`bench/results/dictation-cleanup-2026-12-10.md`, « The product path »: the
controller's cleaner over the shipped runtime and the 4B, the 34 invented
cases, light level.

- **Release to paste**: unchanged with the cleanup off, and for a dictation
  with nothing to clean (the gate costs 0.14 ms at most). With something to
  clean, 0.84 s more at the median, 1.32 s p95, the model warm: a sentence
  lands about 1.1 s after the release instead of 0.25 s.
- **At the press**, the model loads and reads the instructions once (one
  token asked, nothing said in it): the first cleanup after a load then
  costs 0.84–1.38 s instead of 1.32–1.57 s. Released before the model is
  up, the deadline gives the raw text.
- **Memory**: 3.0 GB resident, 0.50 GB footprint while loaded; unloaded
  300 s after the last cleanup (measured), nothing while the setting is off.

## Measured on a 16 GB Air (2026-12-11)

runner-mac-01, MacBook Air M2 (Mac14,15), 16 GB, macOS 27; the signed
0.26.0 `Sondine Text.app` and the pinned Qwen3.5 4B, through the product's
`DictationCleaner` and `createCleanupEngine`; 10 invented `say` dictations
transcribed by Cohere Transcribe 2 Nano. Its owner's apps kept the load
at 17 to 73 (four processes near 100 % CPU each) and 5.6 GB in swap; it
never went under 4 in two hours.

|                                          | Air M2 16 GB, busy                           | M5 32 GB (above)          |
| ---------------------------------------- | -------------------------------------------- | ------------------------- |
| First load after the download            | 16.1 s; 157 s in an earlier run              | —                         |
| Load, file warm                          | 4.6 s                                        | 1.5–2.5 s                 |
| Press to ready (load, instructions read) | 7.8 s                                        | —                         |
| Writing                                  | ~6 tokens/s                                  | ~33 tokens/s              |
| 5 dictations to clean (6–38 words)       | 5 past their deadline; 2.1–20.4 s without it | 0.84 s median, 1.32 s p95 |
| 5 with nothing to clean                  | skipped, 0 ms                                | the same                  |

Both first loads read the same 2.8 GB from the disk: 180 MB/s in the
first, 20 MB/s in the slow one, with 75 MB free and the compressor
growing. Memory pressure from the other apps, not the disk. The answers
were right where they came (4 of 5 kept by the check, one refused): the
Air cleans, too late for a paste.

## Consequences

- A dictation with something to clean waits 1 to 2 s more on the Mac
  (Léger, 4B), 1 to 2 s with Claude started at the press; one without waits
  nothing.
- One more model to download (2.7 GB) and one more server process at times.
- ADR 056's « Leave » row for Hex's rewrites becomes « Adapt ».

## Rejected

- **Paste raw, then replace**: unsafe in other apps (above).
- **The 2B**: fast, but leaves most self-corrections and half the fillers.
- **Réécrit on the Mac**: drops dictated sentences that sound like orders.
- **Cleaning everything**: four dictations in five have nothing to clean.

## Questions put to Téo (answered above)

The eight questions of the proposal, each answered « oui » as recommended:
the levels, the default, the wait, the model, skipping when there is
nothing to clean, the storage, Claude's consent, and no setting by app.
