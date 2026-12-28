# 067 — DiCoW on this Mac: the efficient transcription

Status: Proposed — 2026-12-21; Accepted, with Téo's words, once the
coordinating thread has reviewed the weights' repository and made it
public. From Téo, 2026-12-21: « oui, remplace le tier léger, parfait et
même pour les 32 giga avoir la possibilité de choisir entre nemotron et lui
ça peut être utile », then, with the loop guard's figures: « Je pense que ça
serait plus pertinent du coup d'avoir dicow par défaut partout et d'avoir
un petit truc éducatif qui dit si votre diarisation a mal marché ou est
dans plusieurs langues, etc. Dans les cas où Nemotron est meilleur,
proposer de retranscrire avec Nemotron. Mais en général, peut-être qu'on
peut partir sur du défaut avec dicow. » On hosting: « on fait ça ».
Supersedes ADR 062's engines (Qwen3-ASR 1.7B, Parakeet's light pass) and
keeps its consent rules. Amends ADR 066 (« No change to local macOS desktop
yet »), ADR 018 (both rows: DiCoW is the default on every Mac), ADR 040
(« Ce Mac » is DiCoW, or Nemotron from 32 GB), ADR 028 (« one heavy
model » counts DiCoW) and ADR 016's admission (« When it starts » below).
Amended 2026-12-24 (Téo: « oui »): the worker hears the user's words (« The
user's words » below, ADR 046).

## Context

ADR 062 gave Macs under 32 GB a light transcription at 30.2 % tcpWER
(Qwen3-ASR) or 33.8 % (Parakeet), a tier below Nemotron's 17.9 %. ADR 066 put
DiCoW v3.3 large (BUT-FIT, CC-BY-4.0) on the Cloud at 18.33 %, and left the
Mac aside: no FDDT layers in speech.cpp or transcribe.cpp, no Python in the
sandbox.

Branch `t3/dicow-on-mac` ported DiCoW to whisper.cpp v1.8.3 (MIT) with a
patch of ours, outside the app (`apps/bench/src/asr/dicow-native/`,
`bench/results/dicow-native-2026-12-20.md`,
`bench/results/dicow-mac-2026-12-20.md`). On the eight SUMM-RE meetings, on
runner-mac-01 (M2, 16 GB), speech.cpp's Sortformer first and gone before
DiCoW loads:

| Path                                    | tcpWER  | Speed (M2) | Memory  | Download |
| --------------------------------------- | ------- | ---------- | ------- | -------- |
| Nemotron 3.5 Transcribe 30B (reference) | 17.90 % | 2.7× (M5)  | 19.0 GB | 19 GB    |
| DiCoW native `Q8_0`, loop guard         | 17.29 % | 3.15×      | 2.75 GB | 1.7 GB   |
| DiCoW native `Q5_0`, loop guard         | 17.55 % | ~3.0×      | 2.19 GB | 1.1 GB   |
| Qwen3-ASR 1.7B, ADR 062 (replaced)      | 30.2 %  | 4.3×       | 2.41 GB | 2.2 GB   |
| Parakeet, ADR 062 (replaced)            | 33.8 %  | —          | 2.6 GB  | (live's) |

- FP16 parity with PyTorch: 0.00 pt on `047a_EDRH`, the 14 segments of a
  60 s clip identical word for word.
- Speed is the run without the guard, on a quiet runner (`Q8_0` 3.15×); the
  guard's run had an outside load of 9.6 to 16 and gave about 2.6×, of which
  the guard itself is under 2 s over the eight meetings.
- Since then the worker decodes two voices at once and has Metal kernels of
  its own: about 30 % less time, every word, voice and time unchanged
  (`bench/results/dicow-speed-2026-12-22.md`). The eight meetings were not
  timed again: the table's speeds are the worker before.
- DiCoW's memory is the Mac's: the median of the system's wired pages while
  it decodes, minus their median in the 8 s before the worker starts, on two
  minutes of a four-voice meeting, median of three runs. The worker before
  took 2.93 GB and 2.36 GB, counted the same way. The 2.53 GB and 1.93 GB
  this ADR first gave came from `/usr/bin/time -l`, which misses the pages
  only the GPU writes; the other rows still come from it or from their own
  measure, so they compare only roughly. A longer recording takes more:
  about 0.85 GB per hour of sound, estimated from `time -l`.
- Without the guard, greedy decoding looped in one 30 s window (`Q8_0`, at
  18.46 %) or two (`Q5_0`, at 19.46 %). The guard (commit `5365fe5`, results
  in `7211017`, section 6) fired in 4 of 2,338 windows, each a real loop,
  each repaired by a retry at T = 0.2 or 0.4; no loop remains. Every meeting
  where it did not fire gives the same output to the figure; the one rise is
  `012c_EBPZ` in `Q8_0`, +0.10 pt from its retried window.
- Real word times, by DTW on large-v3's alignment heads, a word's time taken
  at the middle of its tokens: median error 30 ms, bias −3 ms, p90 185 ms,
  6.9 % of words off by more than 0.25 s (`Q8_0`; `Q5_0` 30 ms, 184 ms,
  6.8 %), no segment stretched. Nemotron's, repaired, is 50 ms; `worker.py`'s
  estimate 139 ms.

On this one corpus, in one language, DiCoW now does better than Nemotron
(17.29 % against 17.90 %); ADR 018's rule (a cheaper engine within 2 points)
is met at every size of Mac. Téo makes DiCoW the default everywhere, 32 GB
included, Nemotron an option from 32 GB, with a notice that offers it on an
episode DiCoW probably got wrong.

## Decision

### What the user sees

Settings › Transcription keeps its four cards (ADR 040, ADR 062); the two
« Ce Mac » cards name what each engine is for, as the Cloud's « Moteur »
row does (ADR 066), with the same two words:

| Card                  | FR                                                                                                                                                                             | EN                                                                                                                                                       |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DiCoW                 | « Ce Mac · efficient »                                                                                                                                                         | "This Mac · efficient"                                                                                                                                   |
| detail                | « Rien ne quitte ce Mac. Recommandé. »                                                                                                                                         | "Nothing leaves this Mac. Recommended."                                                                                                                  |
| ⓘ, on hover and focus | « Aussi précis que le modèle de référence sur nos réunions de test en français : environ un mot sur six faux ou donné à la mauvaise voix. Une seule langue par conversation. » | "As precise as the reference model on our French test meetings: about one word in six wrong or given to the wrong voice. One language per conversation." |
| Nemotron              | « Ce Mac · conversations multilingues »                                                                                                                                        | "This Mac · multilingual conversations"                                                                                                                  |
| detail                | « Pour les conversations qui changent de langue. 19 Go à télécharger. »                                                                                                        | "For conversations that change language. A 19 GB download."                                                                                              |
| on a Mac too small    | « Demande un Mac de 32 Go. », greyed, no ⓘ                                                                                                                                     | "Needs a Mac with 32 GB.", greyed, no ⓘ                                                                                                                  |

« Ce Mac · efficient » comes first in the first run and in Settings, whatever
the Mac's memory; the multilingual card after it, greyed on a Mac too small
for it (Téo, 2026-12-22).

DiCoW's models step is one card named after the engine, with its size and one
button, « Télécharger (2 Go) », that fetches every file it lacks: one
progress, « Pause », the download resumed with what is left (« Reprendre le
téléchargement ({size}) »), and what went wrong. Behind « Détails », closed
at first, one line per part, what it does first and its model's name small
under it: « Écrit ce qui est dit » (DiCoW v3.3 large), « Reconnaît qui
parle » (Nemotron 3 Diarization 99M), « Ajoute majuscules et ponctuation »
(XLM-RoBERTa Punctuation Truecase, its two files one line), each with its
size, its state on the same line (« Installé » or a percentage) and its
license as a link at the end; « Choisir un fichier… » once, for the list
(Téo, 2026-12-22: « pourquoi ici on télécharge 4 trucs ? »). When only the capitals and punctuation's files fail, the engine is
ready (« Prêt à transcrire, sans majuscules ni ponctuation pour l’instant. »)
and the rest can be resumed (Téo, 2026-12-22).

Its size follows the Mac's memory:
« 1,7 Go à télécharger » / "1.7 GB to download" from 16 GB, « 1,1 Go » /
"1.1 GB" on 8 GB, plus the diarizer's 0.1 GB when it is not installed, and
the 0.28 GB of the capitals and punctuation's model (« Readable text »
below), which comes in the same download: 2.0 GB from 16 GB, 1.5 GB on 8 GB
with everything to fetch. Sizes are decimal, as the app shows them
(`renderer/lib/bytes.ts`): `Q8_0` is 1,657,893,107 bytes, `Q5_0`
1,082,495,027, the readable model's two files 283,977,703, Nemotron
18,997,225,856. Peaks
and memory elsewhere in this ADR are measured footprints, in GB of RAM.

« Ce Mac · efficient » is the choice the
first run offers on every Mac, 32 GB included; from 32 GB « Ce Mac ·
conversations multilingues » (Nemotron) stays an option, there and in
Settings. A choice already made is never changed: a 32 GB Mac already on
Nemotron stays on it; only the first run and the default change (Téo,
2026-12-21).

The introduction of its models step (`welcome_light_intro`, renamed
`welcome_efficient_intro`), in the first run and in Settings: « Il tourne sur
ce Mac et n’envoie rien. En attendant le téléchargement, Sondine enregistre et
transcrira plus tard. » / "It runs on this Mac and sends nothing. Until it is
downloaded, Sondine records, and transcribes later."

The cards say neither that DiCoW fits an 8 GB Mac, which is deduced and not
measured (« Memory » below), nor that it is as precise in another language
than French, the only one measured (« Measuring outside French »).

ADR 062's consent holds unchanged: no server is ever switched on for the
user; the first run picks DiCoW on every Mac, and its download is the
user's to start; Nemotron comes after it, greyed under 32 GB, there and in
Settings. The choice stays
`compute.choose({ destination: "device", deviceMode })`; no new procedure,
no new usage event, nothing new in the anonymous report (ADR 042).

`deviceMode` becomes `"nemotron" | "dicow"` (was `"full" | "light"`): a
migration rewrites the stored row once (`full` → `nemotron`, `light` →
`dicow`), so no alias stays in the code. A user who had chosen the light
transcription keeps a local choice, `dicow`, and is not asked again: their
queue waits with `no-model`, and a notice offers DiCoW's download, which
they start (decided by the coordinating thread, 2026-12-21).

An install from before that never stored a choice (no `compute` row, but
settings, recordings or runs) is settled once, by core at launch
(`settleDefaultEngine`, `core/compute/default-engine.ts`): Nemotron if its
file is there, installed or partly downloaded, otherwise DiCoW, whatever the
Mac's memory. A stored choice, of this Mac, the user's machine or the Cloud,
is never changed, and a new install stores nothing: it reads the default,
DiCoW (Téo, 2026-12-22).

The multilingual engine's model, 19 GB, stays on the Mac when the user moves
to another engine. Settings › Transcription then shows it under the choice,
« Effacer (19 Go) » behind « Détails », asked first, the dialog saying it
can be downloaded again. One procedure, `models.erase`, not counted until the
question names it (ADR 042); core refuses any other model (the diarizer, a
dictation's, the journal's) and refuses Nemotron's while this Mac
transcribes with it (Téo, 2026-12-22).

### The engine

- **Runtime.** whisper.cpp v1.8.3, commit
  `2eeeba56e9edd762b4b38467bab96c2517163158`, fetched at build time, checked
  as transcribe.cpp is (HEAD, clean tree, notices by sha256), then our patch
  applied (`native/dicow-worker/whisper-cpp-dicow.patch`, moved from the
  bench): the 33 diagonal FDDT layers and the STNO input
  (`whisper_set_stno`), the early `<|endoftext|>` rule, the full 448-token
  window, exact GELU, `generation.py`'s segment slicing, silent-window
  skipping, DTW with `WHISPER_AHEADS_LARGE_V3`, and the loop guard.
  whisper.cpp's and ggml's MIT notices go in the bundle's Resources and the
  third-party notices, as transcribe.cpp's do; the patch is Sondine's,
  under the repository's license (decided by the coordinating thread,
  2026-12-21).
- **The helper.** « Sondine DiCoW.app », staged by
  `apps/desktop/scripts/dicow-worker.mjs` exactly as
  `transcribe-worker.mjs` stages « Sondine Transcribe.app »: static
  libraries, Release, Metal, kernels compiled ahead into
  `default.metallib`, the worker linked against system frameworks only,
  App Sandbox with the models read-only (`entitlements.dicow.plist`, a copy
  of the transcribe one), no network entitlement, no network code. A
  separate app, not a second executable in Sondine Transcribe: whisper.cpp
  and transcribe.cpp carry two ggml versions whose symbols and
  `default.metallib` would collide.
- **The worker** (`native/dicow-worker/sondine-dicow-worker.cpp`) speaks
  protocol 3 as `sondine-transcribe-worker` does, so
  `createSpeechWorkerEngine` drives it. The JSON, base64 and output code
  both workers need moves to `native/worker-common/`, used by both. One
  addition: the `transcribe` message carries `"turns"`, the diarizer's
  `[speaker, start, end]` in seconds; the worker builds the STNO masks
  (`get_stno_mask`, as `worker.py`), runs each voice over the request's
  30 s windows, skipping a window where the voice is silent, and answers
  `end` with segments, speakers and the words' times. Progress per
  (voice, window). `cancel` reaches whisper.cpp's abort callback between
  decode steps. Failures in fixed words as ADR 066's: `fatal` `model_file`
  (not a DiCoW GGML file) or `model_load`; per request the protocol's
  `invalid_argument` (option `turns` for malformed turns), `out_of_memory`,
  and `inference_failed`. `turns` gets golden fixtures
  (`packages/engines/src/dicow-native/fixtures`) read by the TypeScript
  client's test and by the worker's own (`pnpm --filter @sondine/desktop
  test:dicow`, no model needed).
- **Diarization first, never beside DiCoW.** Core runs `speech diarize`
  (speech.cpp 0.9.3, Nemotron-3-Diarization 99M Q8_0, audio on
  `/dev/stdin`) as ADR 062 does, the worker unloaded before it; the worker
  starts once the turns are in (about 2 s to load `Q8_0`) and stops before
  the next diarization. `light.ts`'s diarizer code (`speechDiarizer`,
  `parseDiarization`, `waveFile`) moves to `diarize.ts`; ADR 062's cut at
  voice changes (`splitAtVoices`) goes, as DiCoW takes the turns as they
  are. Resources: `dedicated`, `exclusive`, `tracesWhenWarm: false`, as
  Qwen3-ASR's.
- **Loop guard.** Greedy decoding as `worker.py` (no previous-window prompt,
  no temperature fallback) except when a 30 s window reaches 444 tokens
  without `<|endoftext|>` or its gzip ratio passes 2.4: that window alone is
  decoded again at T = 0.2 to 1.0 (a fixed seed, so a run is repeatable),
  and if it still loops the repeated n-gram is cut after its first
  occurrence. `end` carries the counts (`guard: { retried, cut }`), which
  the run's `engine_config` keeps: no text, no time. Acceptance: on the
  eight meetings, no window at 444 tokens, `Q8_0` at or under 18.46 %, and
  `Q5_0` within 0.5 pt of `Q8_0`. Met (`7211017`): 4 windows of 2,338
  retried, none cut, none left at 444 tokens; `Q8_0` 17.29 %, `Q5_0`
  17.55 % (0.26 pt above); the one meeting that rose is `012c_EBPZ` in
  `Q8_0`, +0.10 pt.
- **The user's words** (ADR 046, « The engine hears the list »). Capability
  `words: { max: 500 }`. The `transcribe` message may carry `"words"`, up to
  500 strings of 1 to 100 bytes, never the process's arguments; a malformed
  array is the protocol's `invalid_argument` (option `words`), with golden
  fixtures beside the turns'. The worker's prompt (`prompt/4`'s, as `prompt/2`'s):
  `<|startofprev|>`, each word with a space before it and a comma after it, a
  period after the last (« Sondine, Localify. »), the separator tokenized
  apart; the same on every window (`carry_initial_prompt`), nothing of the
  window before (`n_max_text_ctx` the prompt's length). Whole words in the
  order given until 223 tokens (`dicow_words_fit`), as whisper.cpp keeps no
  more and would cut the start. At T ≥ 0.5, the loop guard's last tries,
  whisper.cpp decodes without it. Bare words (`prompt/1`) lost speech: a
  name alone for the sentence it opened, on 4 % of short cuts, and empty
  traces.
  **Echo guard**: a line made only of the prompt's words, matched whole,
  case and the punctuation around each aside (`dicow_words_listed`), is
  « listed »; one voice's listed lines, each within 3 s of the one before,
  holding 3 such words or more, are that voice decoded again without the
  prompt from 1 s before to 1 s after them, and the new lines whose middle
  falls inside replace them. A word said once or twice stays. It runs after
  the loop guard.
  **Lost speech** with `prompt/2`, on the maintainer's 84 short recordings
  tried by the coordinating thread with 20 words: names right 14 times
  instead of 7 and none invented, but 2,846 words instead of 3,012, nearly
  all from two lines that cover a whole stretch with almost nothing in it (21
  words in 26.3 s where the same stretch has about 110 without the list; 6
  words in 13.1 s instead of 44). Neither the echo guard nor the loop guard
  sees them. A line of 4 s or more under 1 word a second flagged those two
  and none of 357 short lines without the list, 2,300 and 2,306 lines of two
  calls without and with a list, or 139 lines of a noisy conversation with
  one. So two more guards follow the echo guard, only when the request had
  words, each decoding a voice again without the prompt. **Hollow line**: a
  line of 4 s or more under 1.5 text tokens a second (`dicow_line_hollow`;
  Whisper's tokens, so that a language written without spaces counts too),
  decoded again over its extent, the new lines whose middle falls inside
  replacing it only when they hold more text tokens. **Uncovered speech**
  (`prompt/4`): `prompt/3` had a « thin voice » guard instead (a voice with
  no line, or under 1 text token a second of its turns, decoded again
  whole), and the coordinating thread then found, on a conversation of 44
  min, two stretches of one voice (13.5 s and 23.3 s, 147 words of 7,938
  without the list) with no line at all, of any voice, while that voice had
  lines before and after. The patch's loop skips a voice's window whose
  first token is `<|endoftext|>`, and whisper.cpp what is left of a window
  that ends on a single timestamp: with the prompt, either can leave speech
  without a line. Rather than change the patch (its sha256, its output
  without words), the worker looks at the result: a voice's turns joined
  across silences of 0.5 s or less, minus the extent of its lines
  (`dicow_uncovered`); each stretch left of 2 s or more, or of 0.3 s when
  the voice has no line at all, is decoded again over its extent, and the
  lines it gives whose middle falls inside are added, nothing replaced.
  `end` carries `words: { method, given, kept, prompt_tokens, again, lines,
  hollow, hollow_kept, uncovered, uncovered_added }`, counts only, and only
  when words were given; the run's `engine_config` keeps them as `words`
  (the method), `wordsGiven`, `wordsKept`, `wordsPromptTokens`,
  `wordsAgain`, `wordsLines`, `wordsHollow`, `wordsHollowKept`,
  `wordsUncovered`, `wordsUncoveredAdded`. stderr
  counts them too, never a word. Without
  `words`, or with an empty array, the output is the same byte for byte
  (checked on the 606 French requests of the bench). Measured in
  `bench/results/dicow-vocabulary-prompt-2026-12-24.md`: with `prompt/4` and
  20 words, 1 cut under half instead of `prompt/2`'s 4, no trace emptied
  instead of 4, no stretch of 2 s lost on the slices, VoxPopuli, the traces
  and 4 SUMM-RE meetings sent whole (the public data never showed one with
  `prompt/3` either), +2.0 % time on 5-minute slices and +8.6 % on whole
  meetings; in Japanese (120 FLEURS utterances, `prompt/3`), no guard fired.
- **Word times.** DTW on large-v3's ten alignment heads, never the turbo
  heads in DiCoW's `generation_config.json` (they give 818 ms median),
  clamped to its segment. A token's boundaries sit halfway between its DTW
  anchor and its neighbours' (`dtw-large-v3-mid/1`): 30 ms median error on
  the eight meetings, against 80 ms with the anchor as the token's start
  (+71 ms bias), and no other option in the worker. A segment starts no
  earlier than the first turn of its voice it overlaps: a voice entering
  mid-window gets `<|0.00|>` from the model, and its segment and first
  word would open at the window's start (found on a signed run,
  2026-12-22; `dicow_segment_start`, tested without a model). Measured
  again on the eight meetings with the bound
  (`bench/results/dicow-segment-start-2026-12-22.md`): the same 17.29 % and
  17.55 %, the same 30 ms median, and each segment's first word at 45 ms
  median and 395 to 398 ms p90 against 400 ms without it. It moves about one
  segment in seven, by 10 ms median and 0.85 s at most. Anchoring the start
  on the first token's DTW time gains nothing more and is not added.
  Capabilities
  `wordTimestamps: true`: each word carries its time into the transcript,
  as with Nemotron, and the « Légère » badge does not apply.
- **Languages.** A request always has one language, never one per window:
  without a language in the request (the queue sends none), the worker
  detects it on the request's most active 30 seconds, every voice as
  target, and on the next two most active 30 seconds that overlap none
  before, when the recording has them with 3 s of voice at least
  (`dicow_language_windows`): a recording under a minute has one. The
  language with the greatest sum of log-probabilities is taken, however
  uncertain, but English counts 20 times less on each window
  (`dicow_language`): the model leans to English without hearing it, 0.44
  on plain silence, and a request heard in the wrong language comes out
  translated. Three windows are for a conversation in two languages: one
  alone may hold the lesser one. Without the correction, adding windows made
  short French requests worse (`bench/results/dicow-language-2026-12-22.md`).
  The prototype's fallback to `fr` goes. A request where the diarizer heard no voice has nothing to
  transcribe: an empty `end`, no detection. The request's `languages` holds
  the one used. Capabilities: Whisper large-v3's 99 (`DICOW_LANGUAGES`,
  shared with the Cloud's engine).
- **Artifacts** (user downloads, pinned, sha256-checked, ADR 005 and 016),
  role `dicow` (was `light`):

  | Model                                       | Size            | License     | For            |
  | ------------------------------------------- | --------------- | ----------- | -------------- |
  | DiCoW v3.3 large `Q8_0`, GGML               | 1,657,893,107 B | CC-BY-4.0   | 16 GB and more |
  | DiCoW v3.3 large `Q5_0`, GGML               | 1,082,495,027 B | CC-BY-4.0   | under 16 GB    |
  | Nemotron-3-Diarization 99M Q8_0 (`9096d41`) | 0.11 GB         | OpenMDW-1.1 | every DiCoW    |
  | XLM-RoBERTa punctuation and case, int8      | 278,908,644 B   | Apache-2.0  | every DiCoW    |
  | its SentencePiece vocabulary (`sp.model`)   | 5,069,059 B     | Apache-2.0  | every DiCoW    |

  The two GGML files are ours, in `Synapsr/dicow-v3.3-large-ggml` on
  Hugging Face (Téo: « on fait ça »), pinned at commit
  `cde2c7a096f9b61d2af096920fb993accd0a749e`:

  - `https://huggingface.co/Synapsr/dicow-v3.3-large-ggml/resolve/cde2c7a096f9b61d2af096920fb993accd0a749e/ggml-dicow-v3.3-large-q8_0.bin`,
    sha256 `6973ac9ba78860c0b50d990a95cb21b38e866247d279c5979f388668ba6bc382`;
  - `https://huggingface.co/Synapsr/dicow-v3.3-large-ggml/resolve/cde2c7a096f9b61d2af096920fb993accd0a749e/ggml-dicow-v3.3-large-q5_0.bin`,
    sha256 `5d98153b438867ee2f84febc7aafad3a6f4608a175333da71ae6f27d5bf09141`.

  `native/dicow-worker/weights/reproduce.sh` rebuilds both byte for byte
  from BUT-FIT's safetensors (checked 2026-12-21: the same three sha256,
  F16 included). The repository's card and the notices name BUT-FIT's model
  at revision `e4198692189ff6058eaa1e7b63401911e0d78974`, and the changes
  CC-BY-4.0 asks to state: converted to GGML, CTC head removed, quantized,
  FDDT layers kept in F32. The repository is private until the coordinating
  thread has reviewed and published it; the catalog's URL works from then.
  Core names the file a Mac needs from its memory (`ModelsStatus.dicow`,
  with ADR 062's 1 GiB margin: a 16 GB Mac reports a little under 16 GiB).

- **Provenance.** A transcript names `dicow-v3.3-large-nemotron-diar`, the
  Cloud engine's id (the same pipeline), runtime
  `sondine-dicow-worker 2 (whisper.cpp 1.8.3)` (2 since the user's words;
  1 before) followed by what became of
  its capitals and punctuation, as the Cloud writes it (`, readable large`,
  `, readable failed`, `, readable missing`, `, readable skipped`; « Readable
  text » below), the GGML file's sha256 as its model (so `Q8_0` and `Q5_0`
  differ), and in `engine_config` the diarizer's sha256, `quant`, `wordTimes`
  (`dtw-large-v3-mid/1`), the guard's counts, the user's words' counts
  (above), and `readableReason` when the marks failed or took a second try.

### Memory, and one heavy model

- **16 GB.** The diarizer (0.58 GB) then DiCoW `Q8_0` (2.75 GB), never
  together. Beside it may
  stay Parakeet's shared worker (2.0 GB in `PARAKEET_RESOURCES`), loaded for
  near-live text or a dictation: about 4.8 GB of models, and more on a long
  recording. The capitals and punctuation (0.74 GB) come after DiCoW's
  worker has stopped.
- **8 GB.** The diarizer, then DiCoW `Q5_0` (2.19 GB), then the capitals
  and punctuation (0.74 GB), never two together. With
  Parakeet loaded beside it, about 4.2 GB of models: too much beside macOS
  and the user's apps. On a Mac under 16 GB a DiCoW pass asks Parakeet's
  shared worker to unload when no live text or dictation holds it, and
  waits otherwise; a dictation that starts during a pass loads Parakeet
  (1 s), as the user waits for its text. The queue's memory check
  (`memory-use.ts`) still decides before each load.
- **ADR 028.** DiCoW is `exclusive`: under `HEAVY_ENGINE_BYTES` (4 GB), it
  is still unloaded before the journal's model loads (6.3 GB) and the other
  way round, at every size of Mac for now. At 32 GB the two would fit
  together; that is a later measurement, not this decision.
- **Not measured yet:** the app's whole cycle with Sondine running on a
  16 GB Mac, and any 8 GB Mac. Both are acceptance steps below.

### When it starts

Téo, 2026-12-22, after ten recordings waited over half an hour on DiCoW for
no reason he could see: « Avec DiCoW, un Mac branché transcrit tout de
suite, même pendant que tu t'en sers. Sur batterie, il attend toujours. »
ADR 016's wait for idle and normal pressure was made for Nemotron's 17 GB;
DiCoW takes 2.8 GB at most.

- **The rule is the engine's.** `EngineResources.automaticStart` says it:
  `in-use` for DiCoW (`Q8_0` and `Q5_0`) and Parakeet, whose dictations
  would otherwise wait for idle at the head of the queue and hold DiCoW's
  jobs behind them; nothing, so `idle`, for Nemotron and the journal's
  model, which keep ADR 016's rule. The scheduler reads the job's engine,
  never its name.
- **What an `in-use` engine waits for**, the user having chosen nothing:

  | Condition               | Automatic job                 | « Transcrire maintenant » |
  | ----------------------- | ----------------------------- | ------------------------- |
  | Power                   | waits on battery              | starts                    |
  | Idle                    | not waited for                | starts                    |
  | Call going on           | waits for its end             | starts                    |
  | Dictation going on      | waits for its end             | starts                    |
  | Memory pressure         | warn enough; critical refuses | the same                  |
  | Swap room before a load | checked                       | checked                   |
  | Heat                    | refuses                       | refuses                   |

  A call is any the helper sees (`call.seen`, ADR 036), answered or not,
  paused or not, call offers on or off. A dictation is Sondine's own
  (ADR 056), heard or its text still being made, or a dictation app's open
  `listens` span seen within 30 s (known only while Sondine captures).

- **A call that begins during a job** lets the request under way finish,
  its segments kept for the job's next attempt, and the job stops before
  its next request (`analysis.stop-after-request`, then a cancellation
  `in-call`); it resumes after the call without sending a finished request
  again. Stopping at once would lose up to a 55 min request's work; letting
  the whole job run would hold the GPU for its whole length. A call or a
  dictation with another refusal (battery, heat, memory) keeps that
  refusal's terms.
- **The switches.** `analysis.waitFor` stores only what the user moved
  (version 2). With DiCoW, a switch never touched follows the table above;
  idle turned on is kept, and the panel then waits for idle as before. A
  row from before 0.28 wrote all three switches at each change, so a `true`
  there cannot be told from the default: its `false` are kept, its `true`
  read as untouched. Someone who turned idle off and on again before 0.28
  gets DiCoW's rule; turning it on again keeps it.
- **The words.** With an `in-use` engine and idle not chosen, the queue
  says « reprend après l'appel » or « reprend après la dictée », never
  « inactif »; the panel adds « personne n'est en appel ni en dictée » and
  says of idle « Ce modèle ne l'attend pas » ; the first run and the
  episode's hint say it transcribes even while the Mac is used
  (`AnalysisStatus.automaticStart`).

- **Measured** on Téo's M5 (32 GB, on power, load average about 9 from
  other work, 2026-12-22): a small Metal window's presented frames over 60 s,
  and a 2 ms main-thread timer's lateness (a stand-in for handling input),
  without and with DiCoW (`Q5_0`, `nice -n 19`, the AMI ES2004a excerpt
  looped to 4 min). Frames longer than 1.5 refreshes: 5 of 3 595 (0.14 %)
  without, 33 of 3 559 (0.93 %) with; the 99th percentile frame stays at
  16.7 ms. Timer lateness at the 99th percentile: 0.35 ms without, 14 ms
  with. A dropped frame every two seconds, and input sometimes handled a
  frame late: noticeable in a fast animation, not in typing. Not measured
  yet: `Q8_0`, the M2 runner, a video call beside it, and Sondine's own
  worker rather than dicow.cpp's (the same patched whisper.cpp). If it
  proves too much, the simplest settings are the worker's priority
  (`setpriority`, or a background QoS) and fewer CPU threads (`--threads`
  2 instead of 4), neither of which changes the text.

### Traces

Seen on Téo's Mac on 2026-12-22: 17 traces queued since 17:47, none done,
everything else transcribed. ADR 016 runs a trace only on an engine already
loaded for other work; DiCoW says `tracesWhenWarm: false`, since each of its
requests starts its worker again, so no trace ever ran on it, and the panel
said they would wait for a loaded model.

- **In lots, as to a server** (Téo, 2026-11-25, for ADR 040): on an engine
  that says `tracesWhenWarm: false`, traces go in the residency (90 s)
  after a conversation or a moment ended on it, and those left when it ends
  wait for the next time; or once `TRACE_BATCH` (30) wait, and that lot
  goes to its last trace. A journal written in the residency starts it again
  when it ends: it goes before the traces, and one longer than 90 s left
  them for the next time (2026-12-23). Still after every other job, the automatic
  journal included: a job that comes in goes first, between two traces; a
  journal that may go is written first, and a refused trace never holds it
  back, nor a journal that waits for idle the traces. At most
  `TRACES_PER_WARM_SESSION` (50) a lot; its count starts again after other
  work, or once 90 s passed with no trace, so a backlog goes 50 at a time
  with a rest between. Nemotron and Parakeet keep ADR 016's rule; the
  Cloud keeps ADR 040's.
- **Admission.** DiCoW's own (`in-use`, above), and power whatever the
  switch says: a trace is never worth the battery. A call or a dictation
  that begins lets the trace under way finish (it is one request), and the
  next waits for its end; unplugged, the next waits for power.
- **The words.** `AnalysisStatus.tracesBatched` tells the panel: « Les
  traces sont transcrites par lot, sur secteur : après une conversation ou
  un moment, ou dès que 30 attendent. »
- **Cost, measured** on runner-mac-01 (M2, 16 GB), 2026-12-22, with other
  work running (load 6 to 19), on 20 synthetic clips of macOS `say` (French
  and English, four voices, 1.6 to 2.7 s, half a second of silence on each
  side), `Q8_0`, the worker of `bench/results/dicow-speed-2026-12-22.md`:
  the median trace took 3.75 s in one series and 5.0 s in a second, busier
  one, as core runs it (the diarizer, 0.12 s, then the worker started
  again). The time is the decoding of one 30 s window; loading is little
  (0.55 s for the worker). One voice without the diarizer, the worker kept
  for the lot, took 2.58 s, the same words in all 20: about 30 % for a
  second path through the engine, and not taken. The capitals and
  punctuation were not measured (their files were not on this Mac): from
  « Readable text » below, at most about 1.8 s a trace, mostly its load, is
  an estimate. A lot of 30 holds the GPU for about two to three minutes.

### The notice: an episode DiCoW probably got wrong

DiCoW follows one language and the diarizer's voices; Nemotron follows a
conversation that changes language and finds its own voices. When an
episode shows a sign that DiCoW worked badly, a notice offers to transcribe
it again with Nemotron (Téo, 2026-12-21).

- **Several languages.** The worker still decodes a request in one
  language, but reads the language probabilities of every window it
  decodes, from the encoder output `whisper_full` already computed: the
  patch runs the one decoder step of language detection there
  (`whisper_get_window_lang_probs`), a few milliseconds a window, no encoder
  run again. `end` gains `heard`, each language at a high probability with
  its count of windows (`{"fr": 41, "en": 9}`: no text, no time), which the
  run's `engine_config` keeps. The episode carries the hint when at least
  two languages are heard. « High » and the least count of windows are set
  on the measures under « Measuring outside French » (FLEURS, the mixed
  French and English probe) and on SUMM-RE's and AMI's meetings, which are
  in one language: their false positives are written here before release.
- **Voices badly separated.** Candidates, all from what the diarizer and
  the worker already give: the share of overlapped speech, the share of
  turns under 1 s, a voice with under 2 % of the speech, and windows where
  a voice is active for more than 5 s and DiCoW writes nothing. Each is
  measured on SUMM-RE's eight meetings and AMI's test meetings against the
  meetings where Nemotron does better than DiCoW by 2 points or more. A
  signal ships only if it separates them, with its false positives written
  here; otherwise only the languages' signal ships. With so few meetings
  the measure may well keep none.
- **Where and when.** Only where it can be acted on (below): Nemotron on
  this Mac from 32 GB, installed or to download, or on the Cloud under
  32 GB once the Cloud's second engine is on. Elsewhere, no notice. Once
  per episode, on its page, above the transcript; closing it is for good.
  The why sits behind a hover or a click, as elsewhere in the app.

| Text           | FR                                                                                                                                       | EN                                                                                                                                             |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| notice         | « Transcription peut-être imparfaite. »                                                                                                  | "This transcript may be off."                                                                                                                  |
| why, languages | « On y entend plusieurs langues, et le moteur efficient n’en suit qu’une. Nemotron suit une conversation qui change de langue. »         | "More than one language is heard here, and the efficient engine follows only one. Nemotron follows a conversation that changes language."      |
| why, voices    | « Les voix s’y chevauchent ou se distinguent mal, et le moteur efficient dépend de leur séparation. Nemotron trouve les voix lui-même. » | "The voices overlap or are hard to tell apart here, and the efficient engine depends on telling them apart. Nemotron finds the voices itself." |
| action         | « Comparer avec Nemotron »                                                                                                               | "Compare with Nemotron"                                                                                                                        |

### Comparing with Nemotron

The notice's action and a quiet button on every episode DiCoW transcribed
lead to the same comparison (Téo, 2026-12-21: « un petit bouton genre
upgrade, et quand on clique dessus, ça explique : tiens, tester cette
version »). « Upgrade » reads as a purchase: the button says « Comparer
avec Nemotron » / "Compare with Nemotron", a text button beside
« Retranscrire » in the episode's menu and its header, never a badge.

**Where Nemotron runs.**

- **From 32 GB:** on this Mac. Not installed: the click opens its download
  (19 GB), which the user starts (ADR 062); the job waits with `no-model`.
- **Under 32 GB, once the Cloud's second engine is on** (#146's
  `cloudEngine`; Téo said yes on 2026-12-22, and the server's part is
  branch `t3/cloud-nemotron-weight`, off until it is measured, as the
  server's GPU is shared; this section holds once it is on):
  - the user has the Cloud: this episode is transcribed there with
    Nemotron (`engine: "multilingual"`), whatever the general destination.
    An hour transcribed by Nemotron counts 1.5 h of the Cloud's credit, to
    favour DiCoW; how the server counts it is ADR 066's, not repeated here.
    The notice and the click's explanation say it before the person
    chooses: « Sur le Cloud, une heure avec Nemotron compte 1 h 30 de
    votre crédit. » / "On the Cloud, an hour with Nemotron counts 1 h 30 of
    your credit.";
  - the first time it leaves the Mac while the general destination is this
    Mac, a confirmation says so (ADR 040, `docs/network.md`), with
    `ConsentPoints` (ADR 057): « L’audio de cet épisode part vers le Cloud
    de Sondine, qui le transcrit puis l’efface. Ce qui est parti ne peut
    pas être rappelé. » / "This episode's audio goes to Sondine's Cloud,
    which transcribes it and then deletes it. What has left cannot be
    called back." The yes is kept (`cloudTrialConsent`), asked again after
    a no; a private zone's episode is refused as today (`private-zone`);
  - without the Cloud: one sentence and a link, nothing sent: « Nemotron
    demande un Mac de 32 Go ; le Cloud de Sondine le propose. » / "Nemotron
    needs a Mac with 32 GB; Sondine's Cloud offers it." → Settings ›
    Transcription, the Cloud's card.
- **Under 32 GB before that:** no notice, no button.

**What the app does not do today, and what this adds.**

- A job runs with the general setting, never its own: `jobs.payload` is
  `{ requested }` (`packages/db/src/jobs.ts`), `finalEngineLayer` reads
  `deviceMode`, `compute.engine()` the destination. The payload gains
  `compare: { from, where }` (`from`: `languages`, `voices` or `button`;
  `where`: `device` or `cloud`); the scheduler gives such a job Nemotron on
  this Mac's lane or the server's, and `RemoteAsr`'s `prefer` takes the
  job's engine before the setting's.
- A new transcript deletes the old one for good: `publishAnalysis` →
  `retireRun` removes its segments, turns, speakers and voices, the run
  stays `superseded` (`packages/db/src/publish.ts`). Corrections and names
  survive as assertions anchored on samples, so they apply to either
  version. A comparison keeps the replaced run instead: status `kept`, its
  rows left in place and out of the search index; `episode_analysis` still
  names the run shown. Switching versions points `episode_analysis` at the
  other run, re-indexes it and projects the assertions again, as a publish
  does. One kept version per episode, dropped when the user keeps one
  (« Garder cette version »), at the next ordinary « Retranscrire », or
  30 days after the comparison. Every read of runs (people's episodes,
  voice recognition, search) is checked to go through `episode_analysis`
  only.

**After the comparison.** Above the transcript, one line:
« Version : Nemotron · DiCoW » (a switch, Nemotron shown first), « Cette
version vous semble : Mieux · Pareil · Moins bien », and « Garder cette
version ». Answering is optional and once; the line goes when a version is
kept. In English: "Version: Nemotron · DiCoW", "This version seems: Better
· Same · Worse", "Keep this version". The click's explanation, before the
job: « Nemotron est le modèle de référence, plus lourd ; il suit aussi une
conversation qui change de langue. Sondine retranscrit cet épisode avec
lui : vous pourrez comparer, et garder la version que vous préférez. » /
"Nemotron is the reference model, heavier; it also follows a conversation
that changes language. Sondine transcribes this episode with it: you can
compare, and keep the version you prefer." Buttons « Comparer » /
"Compare" and « Annuler » / "Cancel".

**Procedures** (`packages/api`, the window's only, no MCP tool):

| Procedure                | Event              | `USAGE_RULES` | What                                                          |
| ------------------------ | ------------------ | ------------- | ------------------------------------------------------------- |
| `analysis.compare`       | `engines_compared` | `never`       | queues the comparison: `{ episodeId, from }`                  |
| `analysis.switchVersion` | `version_switched` | `never`       | shows the other version: `{ episodeId }`                      |
| `analysis.rateVersion`   | `version_rated`    | `never`       | `{ episodeId, verdict: "better" \| "same" \| "worse" }`, once |
| `analysis.keepVersion`   | `version_kept`     | `never`       | keeps the version shown, drops the other                      |

`never`, because the counts that matter need values an event count does not
carry (which door, which answer): they go in the report's own field below,
and nothing is counted twice.

**What the report gains: version 2 of the question (ADR 042).** Téo said
yes to these three fields, `from`, `verdict` and `reverted`, on 2026-12-22,
knowing that the yeses already given are asked again; no other field.
Nothing is collected before PR 5 ships them.

- `trials`, absent on a day without a comparison, each count rounded down
  to ADR 042's scale (1, 2, 3, 5, 10, 20, 50, 100, 200, 500), a zero left
  out:
  - `from`: `{ "languages": n, "voices": n, "button": n }`, comparisons
    queued by each door (`voices` only if that signal ships);
  - `verdict`: `{ "better": n, "same": n, "worse": n }`, answers given;
  - `reverted`: n, episodes where the version kept, or still shown 30 days
    on, is DiCoW's.
- No text, no duration, no episode id, no engine version, no time of day.
  `memory`, already sent, says whether the comparison ran on this Mac
  (`32plus`) or the Cloud.
- `USAGE_REPORT_VERSION` 1 → 2, the schema test pinned to it.
- The question, version 2: `usage_what` unchanged; « Voir ce qui est
  envoyé » gains `usage_sent_trials`: « Si vous comparez un épisode avec
  Nemotron : par quel chemin, votre avis (mieux, pareil, moins bien), et si
  vous êtes revenu à la première version, arrondi » / "If you compare an
  episode with Nemotron: from where, your answer (better, same, worse), and
  whether you went back to the first version, rounded".
- Someone who said yes to version 1: ADR 042's rule as built
  (`usage.ts`): the yes no longer holds, the counts waiting are deleted,
  nothing is counted or sent, and the sidebar asks again, its question led
  by one line: « Nouveau : le rapport compte aussi vos comparaisons avec
  Nemotron. » / "New: the report also counts your comparisons with
  Nemotron." A no to version 1 is not asked again.
- **No local measure of the gap between versions.** A coarse band of words
  changed would say that the versions differ, not which is right; the
  user's answer and their return to DiCoW say that. Not added.

### Delivery

- PR 4, after PR 3: the notice. The patch's language step, `heard`, the
  measure of the signals (Nemotron and DiCoW passes on AMI's test
  meetings), the notice and its texts. About 1.5 to 2 days, half of it the
  measure.
- PR 5, after PR 4: the comparison. The job's `compare` and its routing
  (about 1 day), kept versions and the switch (1 to 1.5 days), the window
  (1 day), the report's version 2 (half a day): about 4 days. The Cloud's
  part waits for its second engine; the report's part for Téo's yes on the
  fields.

### What becomes of the old

- **Episodes transcribed light** keep their transcript and their
  « Légère » badge: their runs name `light-qwen3-asr-1.7b` or
  `light-parakeet-tdt-0.6b-v3`. The badge is read from that list of two
  retired ids, not from the `light-` prefix. Its tooltip:
  « Transcrite par l’ancienne transcription légère, moins précise. Pour la
  refaire avec le moteur efficient : « Retranscrire ». » / "Transcribed by
  the former light transcription, less precise. To redo it with the
  efficient engine: « Transcribe again »."
- **`analysis_runs.engine_id`** is never rewritten: old rows keep their
  engine, new ones name DiCoW. No migration of runs.
- **Qwen3-ASR's code goes**, in the release that brings DiCoW:
  `LIGHT_ASR_ARTIFACT`, `LIGHT_ASR_MANIFEST`, `createLightQwen3Engine`,
  `createLightParakeetEngine`, `lightTextFor`, `lightArtifactsFor`,
  `light-engines.ts`, `splitAtVoices` and its tests, `light.real.test.ts`,
  Parakeet's fourth handle (`shareEngine(engine, 3)`), role `light`,
  `ModelsStatus.light`, the `compute_device_light*` and
  `welcome_light_intro` messages, and the guides' lines on the light
  transcription. The bench keeps its Qwen3-ASR probe: it reproduces
  ADR 062's figures and is not product code. A search for each old name
  (`rg`) is part of the last pull request.
- **Qwen3-ASR's file** (2.18 GB) is deleted by core at the first launch of
  the release, since no engine reads it any more (decided by the
  coordinating thread, 2026-12-21); the `changes/` note says so. Nothing
  cleans orphaned artifacts today, and the dictations' `retired` models
  are another case (kept for whoever chose them): the catalog gains
  `REMOVED_ARTIFACTS`, the `{ artifactId, version }` of an engine that is
  gone, whose directory under the models folder Models deletes at launch.
  Never a file outside it (`knownLocations`, the bench's copies).
- **No « Tout retranscrire »:** each episode's « Retranscrire » is enough
  (coordinating thread, 2026-12-21).

### Measuring outside French

Every figure above is French (SUMM-RE, CC-BY-SA-4.0). Before release:

1. **AMI Meeting Corpus** (English, CC-BY-4.0, checked at the pinned
   revision), its test meetings, summed headsets and the far-field array:
   tcpWER native `Q8_0`/`Q5_0` against Nemotron 30B on Téo's M5. DiCoW was
   trained on AMI's train split, so this checks the port and the language
   path in English, not how DiCoW generalizes; the report says it.
2. **FLEURS** (CC-BY-4.0), already in the bench: German, Spanish, Italian,
   Dutch, Portuguese, English, a few minutes per language joined into one
   request with one voice: the detected language against the truth, and
   WER native against PyTorch MPS (the bench's venv on `/Volumes/T7`).
3. **Changing language:** French and English FLEURS utterances in
   alternation in one request, two voices: what DiCoW writes when a
   conversation changes language. It is expected to fail, and documents the
   card's « une seule langue par conversation ».

No corpus under a non-commercial license (CHiME's, for one) is used.

### Known limit: the M5's tensor API

On an M5 (macOS 27.2.1), ggml logs « error compiling source » at start and
turns its tensor API off, signed or not, in the sandbox or out of it. In
whisper.cpp 1.8.3 `has_tensor` only serves compiling the kernels from
source; with our precompiled `default.metallib` the result is right, but
the M5's neural accelerators go unused. Measured speeds are an M2's, which
has none. Not optimized now; a later whisper.cpp, or a tensor metallib built
as Sondine Transcribe builds its own, is its own change with its own
measure.

### Readable text

DiCoW writes most of its text without capitals or punctuation (98.7 % of
SUMM-RE's segments bare, 100 % of ICSI's), and it takes contractions apart:
« Paul's signature » comes out « paul is signature ». The tcpWER above is
computed on normalized text and does not see it. Its training recipe
normalizes its texts; nothing in the decoder brings the marks back without
costing words (`bench/results/dicow-readable-2026-12-22.md`). Téo approved
the fix: the Cloud's (ADR 066), on this Mac too.

- **What runs.** Once DiCoW's worker is done, `sondine-readable`
  (`native/Sources/SondineReadable`) reads each voice's words, in order,
  and writes their capitals and their commas, full stops and question marks
  with 1-800-BAD-CODE's `xlm-roberta_punctuation_fullstop_truecase`
  (Apache-2.0, revision `d1769a5`), its weights in int8, on ONNX Runtime's
  CPU, four threads. The words never change: the module checks every word it
  returns, core checks them again (`readable.ts`), and the timed words keep
  their times and voices, only their text changed. A silence of 1 s ends a
  voice's sentence. Only in the 23 languages measured
  (`bench/results/readable-languages-2026-12-22.md`); in another, nothing
  starts. The rules are the Cloud worker's, and both answer
  `packages/engines/src/readable/fixtures/rules.json`.
- **French hyphens** (2026-12-23, to ship after 0.28.0). DiCoW writes French
  almost without them: on two of the maintainer's calls, 36 where Nemotron
  wrote 207 over the same sound. In French only, after the model's marks, a
  closed rule over closed lists (`FrenchHyphens`, the server's `hyphens.py`,
  their lists and cases in `packages/engines/src/readable/fixtures/hyphens.json`)
  joins two neighbouring words of one segment where the sentence settles it:
  est-ce, peut-être, c'est-à-dire, inversions (« y a-t-il », « avez-vous »,
  « dis-moi », « allez-y »), -là and -ci (« celui-là », « là-dessus », « ce
  cas-là », never after a verb that places: « mets ce bouton là »), même,
  numbers under a hundred, and 24 fixed words (rendez-vous, week-end,
  États-Unis with its capitals). Never across segments, with a word the user
  corrected, after a mark, or in a segment that had marks. « peut être » is
  joined only after a finite verb or a word such as mais, donc, c'est, or
  before que or a finite verb, never after a subject: « ça peut être long »
  stays.
  - **Each word keeps its time.** The first word ends with the hyphen,
    « peut- »; the next is glued to it, no space before it in the segment's
    text and in its timed word. So the text reads « peut-être », and the two
    timed words are two ranges of it side by side, each with its own time,
    as word pieces already are. The check (`ReadableFormatter.normalized`,
    `normalizedWord`) takes a hyphen at a word's end as no letter: the letters
    are still checked one by one. Search indexes the same as before (fr-norm
    turns dashes into spaces); copy, export and subtitles read the segment's
    text, one cue a segment; playing highlights a segment, not a word; the
    annotation's words are whole (`wholeWords`), « peut-être » one of them;
    a passage edited cuts at the same ranges; dictation does not go through
    the pass. Where a segment is cut between two tracks right after
    « peut- », that part drops the hyphen (`mapResult`). A line of the
    window may still wrap after a hyphen, as it does for Nemotron's.
  - **Measured** on public texts only (`bench/results/hyphens-2026-12-23.md`):
    99.85 % of the joins right on the half of the Assemblée nationale's
    debates of the 17th legislature kept to check (9.6 M words, spoken and
    edited for the record), every family from 99.52 % (peut-être); 99.4 and
    99.5 % on novels of 1857-1930, their dialogue, every family from 98.2 %,
    « au delà » and « là dedans » not counted (these books write both
    spellings). About 1.3 µs a word in Python, 2 in Swift: some 20 ms for
    the longest request.
  - **Its limits.** It finds 38 % of all the hyphens of the debates: the
    others are compounds outside these families, left apart (as is « il
    viendra peut être »). The texts are edited speech and old novels, no work
    call; SUMM-RE's reference writes most of these words apart, so its
    meetings were used through DiCoW's own text: 186 joins, judged by hand by
    the agent that wrote the rule and not blind, the two wrong ones (a word
    said again) stopped since, so they also tuned it. French only: another
    language's compounds are an open list.
- **Never beside DiCoW.** Core stops DiCoW's worker before it starts the
  pass (the next request would stop it anyway, so it costs no load), then
  one process per request at the lowest priority, its deadline 30 s and
  50 ms for each second of audio (195 s for 55 min), of awake time
  (ADR 016, « Worker »). A process that dies
  within 5 s is started once more (the Cloud's rule), never after a cancel,
  a timeout or a changed word.
- **Never fails a transcription.** Without the helper or the model's files,
  or when the pass fails, the transcript keeps DiCoW's text and is
  published. The run's `runtime` ends with what happened, as the Cloud's
  does: `, readable large`, `, readable failed` (its reason in
  `engine_config.readableReason`, from a closed list: `spawn`, `timeout`,
  `signal-N`, `exit-N`, `bad-answer`, `words-changed`, `tokens-mismatch`),
  `, readable missing` (the model or the helper not on this Mac), or
  `, readable skipped` (a language it does not write, or no word). Never a
  word of the text, there or in a log.
- **A space after a mark** (2026-12-28). DiCoW's tokenizer sometimes has a
  word without its leading space after a mark (` jeudi` `,` `on`), so the
  worker writes « jeudi,on » as one word, and the pass keeps it, as no
  letter changes: 63 spaces in 27 of 8,487 lines of the bench's public
  outputs, 67 of 12,355 lines on the maintainer's Mac. After the pass,
  on this Mac's DiCoW and on a DiCoW result a server sends
  (`spaceAfterMarks`, `packages/engines/src/mark-spacing.ts`, so the Cloud
  needs no deploy), a space goes after `,` or `;` between two letters, and
  after `.` `!` `?` `…` with two small letters before and a capital then a
  small letter after; letters of Latin, Greek or Cyrillic only, never in a
  word with `@ / : \ = _ # +` or `www.`, nor after a `.` with another `.`
  and a letter later. « 3,5 », « 10.30 », « sondine.app », « U.S. »,
  « J.-C. », « :) », and Japanese or Chinese stay as they are. Only a space:
  the word cut in two shares its time by its pieces' lengths in
  characters, as the worker shares a token holding several words; every
  other word and time stays to the byte. Old transcripts are not
  rewritten. Measured in `bench/results/dicow-mark-spacing-2026-12-28.md`.
- **The helper.** « Sondine Readable.app », `sondine-readable` as its main
  executable, App Sandbox with the models folder read-only and no network
  entitlement (`entitlements.readable.plist`, the DiCoW app's), ONNX
  Runtime 1.24.2's MIT license in its Resources and `NOTICE`. Its own app
  rather than a second executable in « Sondine DiCoW.app »: a Swift product
  built by `swift build`, as `sondine-voice` is, where the DiCoW app is
  whisper.cpp's C++ build; the same entitlements, and no nested code to
  sign inside another bundle. `check-package.mjs` checks it is there, signed,
  sandboxed, without network, with its license.
- **The model's files** are two catalog artifacts, role `dicow`, one pinned
  file each as the catalog's unit is (`READABLE_MODEL_ARTIFACT`,
  `READABLE_VOCABULARY_ARTIFACT`), listed in `ModelsStatus.dicow` so DiCoW's
  one download brings them, each checked by its sha256. They are hosted in
  `Synapsr/xlm-roberta-punctuation-truecase-int8` on Hugging Face, pinned at
  revision `212ec283c7840debc700a703b17aa82946aa1591`, with a `LICENSE`
  file, the Apache License 2.0's text (sha256 `cfc7749b…3d30`), which the
  catalog keeps beside the files; the source's repository holds none, and
  its card names Apache-2.0. `quantize-readable.py` makes `q8.onnx` byte for
  byte from the pinned upstream file. A Mac that has DiCoW but not these
  files is not blocked: DiCoW runs and its runs say `readable missing`; the
  models panel offers what is left of DiCoW's download.
- **Cost,** measured on 2026-12-22 through the built helper (`swift build
  -c release`, the real `large` model in int8), on an M2 of 16 GB with
  other work running (load 4.5 to 6), on DiCoW `Q8_0`'s output
  of the eight SUMM-RE meetings (18 to 20.5 min, 2,489 to 5,659 words each):

  | Request                                                                | Time         | Peak footprint |
  | ---------------------------------------------------------------------- | ------------ | -------------- |
  | One meeting, the helper alone                                          | 1.8 to 5.1 s | 0.73 GB        |
  | One meeting, as core runs it (`makeReadable`, lowest priority, checks) | 2.4 to 4.6 s | (the helper's) |
  | 55 min, the longest request DiCoW takes (10,076 words)                 | 6.9 s        | 0.74 GB        |

  Loading is included: about 0.6 % of DiCoW's own 19 min an hour. The words
  and every word's time came back unchanged in all eight; of their segments
  of three words or more, 2,834 had neither capital nor mark before, 75
  after. Its peak, 0.74 GB, is under DiCoW's (2.75 or 2.19 GB) and never
  beside it, so the figures under « Memory » hold. The same helper staged as Sondine Readable.app, signed ad hoc with its
  entitlements and run sandboxed on the model's files in the models folder,
  load 3.6: 2.2 s for the longest meeting, 3.5 s for 55 min, 0.74 GB. The
  figures are also in `bench/results/dicow-readable-2026-12-22.md`
  (« In the app »).

- **Not measured:** the quality of the marks in French conversation
  (SUMM-RE's reference has neither case nor marks), questions outside
  English, a build signed with the Developer ID (only ad hoc here), and a
  Mac of 8 GB.
  Contractions stay apart: the module changes no word (a known limit); in
  French, it writes back only the hyphens of « French hyphens » above.
- **Conversations already transcribed** without marks, by the Cloud since
  2026-12-12 or by DiCoW on this Mac, stay as they are: no pass repairs them
  (Téo, 2026-12-22: « si c'est juste de la ponctuation et des majuscules,
  ça va »). « Retranscrire » transcribes one again, on request, with the
  engine chosen now, which writes the marks: Nemotron, the Cloud's DiCoW
  since its server runs `readable large` (2026-12-22, #154), or DiCoW on this
  Mac once the readable model's two files are installed.

## Cost

- **Always-on path:** unchanged. No capture, VAD or near-live change; the
  helper runs only during a final pass, as Qwen3-ASR's worker did.
- **A final pass:** the diarizer (0.58 GB, about 170× real time), then the
  worker (2.75 or 2.19 GB; about 3× real time on an M2 with three to four
  voices before its Metal kernels, some 19 min per hour of conversation, and
  about 30 % less since, against 14 min for Qwen3-ASR). Its cost grows with the number of voices: each voice decodes
  each window where it speaks. Then the capitals and punctuation, on the
  CPU: 0.74 GB, about 7 s for 55 min.
- **The app:** one more helper bundle (whisper.cpp's static libraries and
  metallib, a few MB; measured at build), and Sondine Readable.app (31 MB,
  ONNX Runtime linked in); the 2.2 GB Qwen3-ASR download replaced by 1.1 or
  1.7 GB, and 0.28 GB more for the capitals and punctuation.
- **Build:** the Metal toolchain, as Sondine Transcribe already needs.

## Consequences

- ADR 018's two rows become DiCoW (`Q8_0` from 16 GB, `Q5_0` below), its
  evidence the figures above: within 2 points of Nemotron, and 0.61 pt
  better on SUMM-RE; revisit with the golden split. From 32 GB Nemotron is
  an option, and what the notice below offers.
- ADR 066's « No change to local macOS desktop yet » and its open follow-up
  on native FDDT end here. The Cloud's worker could take the same DTW heads
  for its word times; that is its own change, with its own measure.
- Not measured: an 8 GB Mac, the app's cycle on 16 GB with Sondine
  running, languages other than French until the three measures above.
  That DiCoW runs on 8 GB rests on the deduction under « Memory » (2.19 GB
  on a 16 GB M2, more for a long recording) until the 8 GB acceptance
  measure; the cards do not claim it.
