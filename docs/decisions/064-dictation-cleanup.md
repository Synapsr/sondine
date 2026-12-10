# 064 — Dictation cleanup: the text tidied before it is pasted, on request

Status: Proposed — 2026-12-10. Amends ADR 056 (« Hex's rewrites by a
language model are out of scope »). Builds on ADR 028 (the journal's local
model and its runtime), ADR 046 (Vocabulary), ADR 063 (the user's Claude,
confined). Measured in `bench/results/dictation-cleanup-2026-12-10.md`.
Téo's questions are at the end; nothing is built until Téo answers.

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

## Decision (proposed)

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

- **Ce Mac**: Qwen3.5 4B Q4_K_M (Apache-2.0, 2.74 GB, a download the user
  starts, pinned by URL, size and sha256 in the catalog, role `cleanup`), on
  the same `Sondine Text.app` runtime, a second server with its own socket.
  Not the journal's 9B: twice as slow and twice the memory for a lower
  score; offered instead of the download only if Téo says so (question 4).
  A Mac under 16 GB gets no local cleanup (the 4B beside Parakeet and the
  helper is about 4.5 GB).
- **Claude**: ADR 063's adapter, confined exactly as the journal's (no tool,
  the schema's only, the egress proxy to `api.anthropic.com`), Sonnet
  recommended. A CLI is started at the key's press when the level needs
  Claude, and given the text at the release: 1.0–1.8 s after the text
  instead of 2.2–3.9 s. A press that ends with nothing (cancelled, too
  short, nothing heard) stops it unsent.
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
asks the model.

### The wait, and the fallback

- The capsule shows « Nettoyage » while the model works; the paste waits.
- **Never paste the raw text and replace it.** Replacing means selecting
  what was pasted in another app's field: synthetic ⇧⌥← presses that count
  on the field's word boundaries, the cursor not having moved, and no
  autocomplete; a chat app may already have sent it on Return; the undo stack
  gets two edits. No app tells us it is safe, so it never is.
- **Deadline: 1 s + 30 ms a word, 4 s at most**, from the release; past it,
  the raw text is pasted, the capsule says « Brut », and the late answer is
  dropped. (The 4B's p95 is 1.9 s on short sentences; 30 ms a word follows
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
  - at least 80 % of the raw text's content words still there (Haiku's
    « None » for a whole dictation fails here);
  - Léger only: no number and no content word the raw text did not hold,
    except the Vocabulary's own terms (how « TanStack Query » replaces
    « ton stack query »).
- Any error, refusal, a stop on length, or the deadline: the raw text.
- Claude: ADR 063's confinement; turning Claude on for dictation asks
  Claude's consent again with a new version that says the dictated text goes
  to Anthropic (or the cloud running the user's Claude), each dictation
  cleaned, as it is said.

### What is kept

- `sondine_dictations` keeps the raw text as today (`text`, the Vocabulary
  applied) and gains the pasted one (`pasted_text`, null when the same) and
  how (`cleanup`: the level, the engine, and `done`, `skipped`, `deadline`
  or `refused`).
- The episode's transcript is the raw text: Sondine remembers what was
  said, and search finds the words spoken. ADR 056's « what was pasted is
  what was said » becomes « what was said ».
- « Dictées »: the row shows what was pasted; on hover, « Copier », and
  « Brut » when it differs, which copies the raw text. « Refaire » transcribes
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
  0.2 % CPU idle. Capture, VAD and the helper are untouched. The scheduler
  counts it like the journal's model: never beside the journal's 9B on a
  16 GB Mac (the journal waits).

### Settings ▸ Dictée

Two rows under « Modèle »; the explanation behind the ⓘ, on hover:

```
Nettoyer  ⓘ                       [ Non | Léger | Réécrit ]
Avec                                          Ce Mac  ›
```

- ⓘ: « Léger retire les euh, les mots répétés et ce que vous corrigez en
  parlant. Réécrit en fait un texte écrit, avec des listes. Trop long : le
  texte brut est collé. »
- « Avec » opens two rows: « Ce Mac » (the model and its size, the download
  when missing) and « Claude » (« le texte part chez Anthropic », « Activer… »
  opening the consent). « Réécrit » is greyed with Ce Mac, its ⓘ « Avec
  Claude ».
- The capsule: « Nettoyage » with the transcribing dots; « Brut » for 1.2 s
  when the raw text went.

### Usage rules and the report

New procedures (`dictation.setCleanup`, the model's download through the
existing models procedures) are `never` in `USAGE_RULES`; nothing in the
anonymous report (ADR 042).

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

## Questions for Téo (each with the recommendation)

1. **Levels**: ship Léger first (Ce Mac, Claude), Réécrit with Claude only?
   Recommended: yes.
2. **Default**: « Non » until you choose, Léger proposed first? Recommended:
   yes, as the dictation itself was off by default.
3. **The wait**: the capsule « Nettoyage », raw after 1 s + 30 ms a word (4 s
   at most)? Recommended: yes; never paste then replace.
4. **The model**: download the 4B (2.7 GB), or reuse the journal's 9B already
   here (no download, about 2× slower)? Recommended: the 4B.
5. **Skip when nothing to clean** (≥ 81 % of your dictations at no cost)?
   Recommended: yes.
6. **Storage**: the transcript keeps what you said, the history shows what
   was pasted with « Brut » to copy the raw? Recommended: yes, no raw-paste
   shortcut.
7. **Claude**: a new consent version naming dictations, Sonnet recommended,
   the CLI started at the press? Recommended: yes, in the same change.
8. **Per-app**: later? Recommended: later; nothing to vary with Léger alone.
