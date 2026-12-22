# 066 — DiCoW + Nemotron-3-Diarization as a lightweight compute engine

Status: Proposed — 2026-12-12 (Loan Talvat, PR #133, numbered 065 there).
Extends ADR 040 (remote compute servers) with a second pinned engine meeting
ADR 018's 2-point revisit bar on SUMM-RE. The Cloud runs it since 2026-12-12.
Amended 2026-12-17 (Téo: « on peut faire les fixes que tu as dit, garder
DiCoW »): the server names the engine that ran, and the Mac records it; the
worker's refusals carry a fixed reason; the image's Python packages are
pinned. See « The server names its engine » and « Failures, in fixed words »
below. Amended again 2026-12-17 (Téo: « oui go » to the choice and its words):
a server may run both engines and let the user choose, DiCoW the default; see
« Choosing the engine ». Amended 2026-12-22 (Téo: « oui » to the large model):
the server writes the capitals and punctuation DiCoW leaves out, on Synapsr's
Cloud since that day; see « Readable text ». Synapsr's Cloud keeps one engine,
DiCoW, for now (Téo, 2026-12-17: « pour le moment, sur le serveur, on va juste
garder un modèle, c'est juste pour prévoir par la suite »): the choice shows
nowhere until a second engine is turned on there. Amended 2026-12-22 again
(Téo: « on n'a pas beaucoup d'utilisateurs qui utilisent le cloud, donc je
trouve ça con de réserver de la place. Est-ce qu'on peut pas faire un truc,
autoriser les demandes et mettre en file d'attente ? C'est pas grave si ça
prend du temps. »): nothing is set aside on the shared card; an engine runs
once the card and the memory have room for it, and requests wait for it; see
« Waiting for room ». Amended 2026-12-22 (Téo: « j'aimerais proposer Nemotron
sur le serveur […] dire que ça utilise 1,5 fois le temps, son crédit, pour
inciter plus les gens à utiliser DiCoW »): where both run, an hour on Nemotron
counts 1.5 hours of a place's plan, and the server counts each engine's hours;
see « Nemotron counts 1.5 ».

## Context

`sondine-compute` (ADR 040) runs `NVIDIA Nemotron 3.5 Transcribe 30B-A4B`
(IQ4_NL, 19 GB) through `speech.cpp`. On 8–16 GB NVIDIA GPUs, MoE expert
layers spill to system RAM (6 to 14.5 GB RAM on top of VRAM, requiring a
24 GB container `mem_limit` to avoid kernel OOM kills), throughput sits at a
few times real time, and speaker diarization is optimized for 13 languages.

`bench/results/diarization-dicow-2026-12-12.md` benchmarked 7 standalone
diarizers and 50+ ASR + diarization pipelines on the exact eight SUMM-RE
meetings used in ADR 018 and ADR 062:

| Engine + diarizer                                  | Params    | tcpWER      | cpWER       | Speakers | Peak VRAM   | Languages |
| -------------------------------------------------- | --------- | ----------- | ----------- | -------- | ----------- | --------- |
| Nemotron 3.5 Transcribe 30B IQ4_NL (ref)           | 30 B      | 17.90 %     | 17.60 %     | 8/8      | 19.0 GB     | 13 diar   |
| **DiCoW v3.3 Large + Nemotron-3-Diarization 99M**  | **1.7 B** | **18.33 %** | **18.11 %** | **8/8**  | **3.93 GB** | **99**    |
| DiCoW v3.3 Large + oracle diarization (ceiling)    | 1.6 B     | 18.29 %     | 17.87 %     | 8/8      | 3.98 GB     | 99        |
| SE-DiCoW + Nemotron-3-Diarization 99M (Apache-2.0) | 1.2 B     | 21.68 %     | 21.37 %     | 8/8      | 2.80 GB     | 99        |
| Cohere Transcribe 2.0 + Sortformer v2.1 (modular)  | 2.1 B     | 26.01 %     | 25.25 %     | 6/8      | 5.27 GB     | 14        |
| Qwen3-ASR 1.7B + Sortformer (ADR 062 light ref)    | 1.8 B     | 30.20 %     | 29.60 %     | 8/8      | 2.34 GB     | 30        |

`DiCoW_v3_3_large` (1.6 B Whisper-large-v3 with diagonal FDDT layers) guided
by Sondine's already-pinned `Nemotron-3-Diarization 99M Q8_0` lands within
**0.43 points** of Nemotron 30B (and **0.04 points** of oracle diarization)
with zero training, 5× less VRAM, and Whisper's 99 languages.

## Decision

**An opt-in lightweight engine for `sondine-compute`.** `sondine-compute`
keeps Nemotron 30B as its default (`SONDINE_COMPUTE_ENGINE=nemotron`) and adds
`SONDINE_COMPUTE_ENGINE=dicow`:

- **Diarization:** reuses Sondine's existing `speech.cpp` 0.9.3 binary and
  SHA-256-verified `Nemotron-3-Diarization 99M Q8_0` (`DIARIZER_ARTIFACT`,
  106 MB, `OpenMDW-1.1`), fed PCM16 WAVE over stdin (nothing written to disk).
- **Target-speaker ASR:** runs `BUT-FIT/DiCoW_v3_3_large` pinned to revision
  `e4198692189ff6058eaa1e7b63401911e0d78974` (`CC-BY-4.0`) in a resident Python
  CUDA worker (`apps/compute/dicow-worker/worker.py`) speaking `speech.cpp`'s
  exact JSON-lines protocol 3 (`packages/engines/src/dicow.ts`).
- **Drop-in for every Mac on Noise protocol v1.** A Mac from before this
  decision (0.27 and older) keeps working with no update: the server's `hello`
  still answers Nemotron's model and version, and a job naming them gets the
  server's engine, whichever it is.
- **No change to local macOS desktop yet.** `speech.cpp` and `transcribe.cpp`
  do not implement DiCoW's diagonal FDDT layers yet, and Sondine does not ship
  a Python runtime inside the macOS App Sandbox. Adding diagonal FDDT to a
  native GGUF/MLX runtime for Mac local transcription is deferred to a separate
  decision.

### The server names its engine

Until 2026-12-17 a Mac recorded every Cloud transcript as Nemotron's
(`nemotron-3.5-transcribe-iq4nl:beta`, Nemotron's SHA-256), DiCoW included.
Both ends read `packages/engines/src/remote/wire.ts` strictly (a Mac 0.27
refuses an answer with a field it does not know, a server a job with one), so
the engine travels in a new first message, not a new field:

- **`engines`** (`Open`, a token): the server answers the engines it runs,
  each `{ id, version, modelSha256 }`, the first being the one a job naming
  Nemotron gets. DiCoW's `modelSha256` is `DICOW_MODEL_SHA256`, a fingerprint
  of its pinned revision and the diarizer's SHA-256. The reply and its entries
  are loose objects, so a later server may say more without breaking this Mac.
- **The job names it.** Before each request the Mac asks `engines`, then
  names that engine's `modelSha256` and version in the `AsrJob` it already
  sends. The server runs a job naming its engine or Nemotron's, and refuses
  any other with `mismatch`; the Mac asks once more if the operator changed
  the engine between the two messages.
- **The Mac records it.** The result's provenance carries the named engine
  (`dicow-v3.3-large-nemotron-diar:beta`, version, fingerprint, and the
  server's runtime, `dicow-worker 1`), and the run's row is updated with it
  when the pass ends (`recordRunOutcome`). A run is still claimed under
  Nemotron's name, the only one the Mac knows before the answer.
- **A server that does not say** (before this decision, or a self-hosted one
  not updated) refuses `engines` with `mismatch`, as any message it cannot
  read. The Mac then sends Nemotron's names and records Nemotron, as before.

The cost is one more Noise handshake per request (no audio, a few hundred
bytes), against requests of minutes.

### Failures, in fixed words

The worker answers a failed request with a code of its own, never the
exception's text, which may quote a path or what was heard: `cuda_oom`,
`cuda_error`, `diarize_exit`, `diarize_output`, `inference_failed`, and at
load `model_load` or `cuda_oom` as its `fatal` code. `worker-engine.ts`
turns a worker's code into the refusal's reason (`cuda-oom`…, any unknown one
`worker-error`), the engine's own refusals carry `bad-request` or
`engine-busy`, and the server logs it with `failed`: no `rejected` without a
reason. A card full during a request (`cuda-oom`) is the server's trouble, not
the audio's: as for a model that did not load, the request waits for room
again (« Waiting for room »), or, where the room cannot be read, the session
is forgotten and the Mac sends it again later. After `cuda_error` the worker exits, since a
failed CUDA context fails every request after; the next request loads a new
one. `FailureReason` gains these words; a Mac 0.27 reads an unknown one as
null.

### Choosing the engine

Téo (2026-12-17): « est-ce qu'on pourrait pas laisser l'utilisateur choisir
quel modèle il veut et mettre en défaut DiCoW ? »

- **One server, several engines.** `SONDINE_COMPUTE_ENGINE` takes a list
  (`dicow,nemotron`), the first the default. `engines` lists them all, the
  default first; a job naming Nemotron's model without an id gets the default,
  so a Mac 0.27 gets DiCoW.
- **The Mac names its choice** with `engine` (the id) in `AsrJob`, only to a
  server that listed several: a server with one, a self-hosted one or one from
  before, would refuse a field it does not know, and the Mac shows no choice
  there. The server runs a job whose `engine` it lists with that engine's
  model and version, and refuses any other with `mismatch`. An id the server
  does not run is not sent: the default runs.
- **One engine on the card at a time.** Before a request for the other engine,
  the server lets go of the one loaded (its worker stops, its memory returns),
  then loads the right one; `IDLE_UNLOAD_SEC` lets go of the one loaded after
  idleness, as before. Requests keep their strict turns between clients: two
  people asking for different engines wait in `queued`, never `busy`, and each
  change costs its time. The server logs `engine-switched` with the two ids
  and how long it took, to see whether grouping requests by engine is ever
  worth the wait it would add. Towards Nemotron, about 45 s (its cold load,
  measured on the Cloud on 2026-12-22); towards DiCoW, about 10 s (the code's
  `DICOW_RESOURCES.coldLoadMs`, not measured there).
  On the Cloud, DiCoW is about 1.6 times as fast as Nemotron, not 3 to 4
  (« Measured on the Cloud's card »): the row says « Plus rapide » /
  "Faster", with no figure.
- **Memory.** The container keeps Nemotron's limit, 24g (14.5 GB resident
  loaded; 16g killed the worker on 2026-12-11), the larger of the two: one
  engine is loaded at a time. When the shared card or the memory is too full
  for Nemotron, its requests wait for room (« Waiting for room »); it never
  falls back to DiCoW in silence.
- **On the Mac**, Settings ▸ Transcription, right under the Cloud's card while
  it is the choice, a row « Moteur » / "Engine": « Efficient (recommandé) » /
  "Efficient (recommended)" (DiCoW, the default) and « Conversations
  multilingues » / "Multilingual conversations" (Nemotron, only for a
  conversation that mixes languages), each with a sentence under the pointer
  (Téo, 2026-12-17). The row shows only when the Cloud's server runs both.
  Stored with the destination (`cloudEngine`), through `compute.engines` and `compute.setEngine`, the
  window's only (no agent, no phone), counted nowhere: nothing new in the
  anonymous report (ADR 042).
- **For now, one engine on the Cloud.** Synapsr's server keeps
  `SONDINE_COMPUTE_ENGINE=dicow`: nobody sees the row, and the user-facing
  guides and changelog say nothing of it until the second engine is turned
  on, with its note then.
- **What leaves does not change**: the same server, the same audio; the choice
  adds an engine's id inside the sealed job. What the server keeps changes
  with the weight: see « Nemotron counts 1.5 ».

### Nemotron counts 1.5

Téo (2026-12-22) wants Nemotron offered on the Cloud, to know who uses it, and
DiCoW chosen more often: Nemotron holds most of a shared 16 GB card (19 GB of
weights, 14.5 GB of RAM besides) where DiCoW takes 4 GB.

- **A weight per engine.** `ServerEngine.weight`: DiCoW 1, Nemotron 1.5
  (`NEMOTRON_WEIGHT`). It applies only on a server that offers a choice: with
  one engine, Nemotron's included, every hour weighs one, since nobody could
  have chosen otherwise (`weightOf`).
- **What is charged.** `usage/<id>.json`'s `seconds` are the plan's seconds,
  audio at its engine's weight, for every plan: the trial's 60 minutes, a
  period's 40 hours, the beta's hours, then top-ups. `own` places stay
  unlimited; their seconds are counted the same way.
- **Admission.** A request is refused with `quota` when its audio at its
  engine's weight, plus the requests not charged yet at theirs
  (`Sessions.pendingSeconds`), is more than what is left. A Nemotron request
  the hours left pay only at DiCoW's weight is refused; the same audio on DiCoW
  passes.
- **The Mac is told.** Each entry of `engines` gains `weight`, optional in
  `ServedEngine` (a loose object; a server from before sends none, read as
  1). Golden answers, with and without it, in
  `packages/engines/src/remote/fixtures/engines-replies.jsonl`. A Mac 0.27
  never asks `engines`: the answer came after it, with #145. `compute.engines` carries the weights to the
  window, and the row says « Conversations multilingues · 1,5× », with « Chaque
  heure d'audio en compte 1,5. » under the pointer (Téo wants the fewest
  words). The gauge reads the server's `usedSeconds`, which is what was
  charged: it needs no change.
- **What the server learns.** `usage/<id>.json` gains `engines`: the seconds
  of audio each engine transcribed for the place in the UTC calendar month,
  by the engine's id. Counts alone, never audio, text, or what a request was.
  `sondine-compute engines` adds them up: each engine's hours of the month,
  and how many places used it. A file from before reads as it is; a file this
  version writes is refused by an older server's strict schema (it reads the
  place as never charged that month): back up `state/` before the update, and
  roll back with the copy.
- **A Mac 0.27** never chooses: its job names no engine, it gets the default,
  DiCoW, at 1× (tested in `compatibility-old-mac.test.ts`).
- **Until Nemotron is turned on** the weight changes nothing: the Cloud runs
  main with « Readable text » since 2026-12-22, DiCoW alone, at 1×, and nobody
  sees the row. The server already counts each
  engine's seconds (`docs/network.md`, the privacy policy). Checkout keeps
  the terms of 2026-11-27 and their consent text, « heures déjà
  transcrites », which is the same as « utilisées » while every hour weighs one.
- **Measured on the Cloud's card, shared, 2026-12-22.** At night, 733 to 899
  MiB free from 00:53 to 01:09 (Paris), and speech.cpp refused to load
  Nemotron in 2.1 s: `out_of_memory: Vulkan0 has 0.8 GiB free, and Nemotron
  3.5 Transcribe needs 3.5 GiB there beside its experts`; the service's log
  showed DiCoW itself failing to load (`cuda_oom`) five times between
  2026-12-20 and 2026-12-22. In the afternoon, on a throwaway server beside
  the service, the same 600 s of two synthetic French voices, one run each, on
  a loaded machine (load average 33 to 73):

  |                                     | 600 s took | × real time | The card                              | The machine's memory available  |
  | ----------------------------------- | ---------- | ----------- | ------------------------------------- | ------------------------------- |
  | Nemotron, unbounded                 | 162 s      | 3.7         | all of it (15.8 GB of 16, 3 MiB free) | 26.5 → 13.3 GiB                 |
  | Nemotron, 6 GiB visible at its load | 366 s      | 1.6         | about 4.3 GiB                         | 27.4 → 4.9 GiB (15.9 GB `anon`) |
  | DiCoW, with its marks               | 103 s      | 5.8         | 4.8 GB at most                        |                                 |

  Nemotron's cold load took about 45 s. Filling the card during its
  transcription changed nothing: no failure, the same speed (only 644 MiB
  were left to take; loaded, it asks almost nothing more), so neither
  `crashed` nor `cuda-oom` came up. Bounded at 8 GiB was not measured: the
  card had another user. The queue served for real meanwhile: a Mac got
  `busy` four times, then its transcriptions went through. Limits: one run
  per line, one clip, one language, a loaded and varying machine; these are
  orders of magnitude, not a benchmark.

- **No bound on Nemotron's share of the card.** speech.cpp 0.9.3 has no
  setting for it (it keeps as many layers of experts on the card as is free at
  its load, `src/common/expert-placement.cpp`; its ADR turned down a load
  parameter), and showing it less at its load saves the card but moves its
  experts to the machine's memory, shared too: 4.9 GiB left in the measure
  above, at less than half the speed. Not coded.

### The day the second engine is turned on

No room is set aside on the card (Téo, 2026-12-22: « on n'a pas beaucoup
d'utilisateurs qui utilisent le cloud, donc je trouve ça con de réserver de la
place […] autoriser les demandes et mettre en file d'attente ? C'est pas grave
si ça prend du temps. »). The server waits for room instead (« Waiting for
room », #155, on the Cloud since 2026-12-22 at 12:36): a request for an engine
that does not fit is answered `busy` at its opening, before any audio leaves,
and one already sent waits in line. Nemotron was measured on the Cloud's card
on 2026-12-22 (above): unbounded, it takes the whole card while it is loaded,
and transcribes at 3.7 times real time. What remains is Téo's choice: turn it
on as it is, or not now. Then:

1. Téo reads the site's texts (branch `t3/cloud-nemotron-weight` of
   Sondine-Website: terms of 2026-12-22, privacy policy), and
   `LEGAL_REVIEWED` goes back to `true`.
2. The site is published, with `/terms/2026-12-22` and `/fr/terms/2026-12-22`.
3. The link of Stripe's default invoice footer moves to the new date.
4. `SONDINE_COMPUTE_TERMS_URL` and `SONDINE_COMPUTE_TERMS_URL_FR` (the
   defaults in `cli.ts`, or the service's environment) move to
   `/terms/2026-12-22`, and Checkout's consent for a subscription says « je
   paierai les heures déjà utilisées, au prorata des 40 h. » / "I will pay for
   the hours already used, pro rata of the 40 h.": hours used and hours
   transcribed then differ, and the new terms count the hours used.
5. `state/` is backed up (`cp -a state state.bak-avant-poids-…`), and the
   running `sondine-compute.js` kept beside it. This version adds no Python
   package: the image stays, and `sondine-compute-dicow:before-readable`, the
   image from before « Readable text », stays the one to go back to beyond it.
6. The server goes to `SONDINE_COMPUTE_ENGINE=dicow,nemotron`,
   `SONDINE_COMPUTE_MODEL` pointing at Nemotron's file (mounted read-only),
   `mem_limit` 24g, keeping `SONDINE_COMPUTE_READABLE_MODEL` and the
   `readable.py` mount. The marks are written for DiCoW's requests alone
   (only its worker is given the model), while Nemotron is off the card and
   out of memory: one engine is loaded at a time.
7. The user-facing texts come back, word for word:
   - `changes/cloud-engine-choice.md`, `type: new`:

     > ## Choose how the Cloud transcribes
     >
     > In Settings ▸ Transcription, under the Cloud's card: Efficient, the default, or Multilingual conversations, for a conversation that mixes languages. An hour on Multilingual conversations counts as 1.5 hours of your plan.

   - In the Cloud's guides, « Au quotidien » / "Day to day", before the
     network's line:

     > **Deux moteurs**, dans **Réglages ▸ Transcription**, sous la carte du Cloud : « Efficient (recommandé) » (DiCoW, par défaut) ou « Conversations multilingues » (Nemotron 3.5 Transcribe 30B), pour une conversation qui mêle plusieurs langues. Une heure d'audio sur Nemotron compte 1,5 heure de votre forfait ; sur DiCoW, une heure. Les deux tournent sur le même serveur, qui reçoit et garde la même chose, et compte les heures transcrites par chaque moteur. Quand quelqu'un vient de transcrire avec l'autre, le serveur change de modèle avant votre demande : 10 à 45 secondes de plus.

     > **Two engines**, in **Settings ▸ Transcription**, under the Cloud's card: "Efficient (recommended)" (DiCoW, the default) or "Multilingual conversations" (Nemotron 3.5 Transcribe 30B), for a conversation that mixes languages. An hour of audio on Nemotron counts as 1.5 hours of your plan; on DiCoW, as one. Both run on the same server, which receives and keeps the same things, and counts the hours each engine transcribed. When someone has just transcribed with the other, the server changes models before your request: 10 to 45 seconds more.

### Readable text

DiCoW writes most of its text without capitals or punctuation. On public
corpora, the segments of three words or more that have neither: all of them on
ICSI's meetings and on FLEURS in English, 98.7 % on SUMM-RE's French meetings,
88 to 98 % on FLEURS in French, German, Spanish and Italian (measured
2026-12-22, on the Mac's conversion of the same weights; the original ones
write the same bare text on the clips compared).

- **On the server,** so that every Mac gets it, 0.27 included, with no update.
  After DiCoW and before `end`, `readable.py` has a small text model
  (1-800-BAD-CODE's XLM-RoBERTa base, Apache-2.0, 279 MB in int8; a 59 MB one is
  accepted too) say where the marks go.
- **The words and the times never change.** Each voice is read apart, a silence
  of 1 s ends its sentence, a segment that has marks stays. Every word is
  checked, by the module and again by the worker. The words' times are spread
  over DiCoW's own text before the marks are written.
- **It never costs a transcript.** It is a process of its own for each request,
  on the CPU (two threads, low priority), stopped after two minutes, first in
  line if the container runs out of memory. Whatever goes wrong, the Mac gets
  DiCoW's text, and the server's log says why, in a closed list of codes and
  never the text's words. A process that dies within five seconds is started
  once more, never one that changed a word or took too long. Without the model's files the server does as before.
- **23 languages,** those written with these marks where it was measured well enough
  (`bench/results/readable-languages-2026-12-22.md`); the others stay as DiCoW writes them.
- **Said in the runtime,** not in the engine's version: `dicow-worker 1,
  readable large`, or `readable failed`, for each request. The engine's id,
  version and fingerprint are what a job must name: changing them would refuse
  the requests of a Mac that asked just before, and the engine is the same.
  The runtime is free text on the wire: a Mac 0.27 reads it and
  does not record it; from 0.28 it goes in the run's row, so episodes written
  before can be told apart. A pass of several requests keeps the last one's.
- **The Mac's module and the server's answer the same examples**
  (`packages/engines/src/readable/fixtures/rules.json`), with a model of fixed marks.

### Waiting for room

The card is shared with the machine's other work (14.9 GB of 16 taken at
00:45 and at 01:09 on 2026-12-22; DiCoW failed to load for it five times
between 2026-12-20 and 2026-12-22, and Nemotron refused to load with 0.8 GiB
free). Nothing is set aside for Sondine: few people use the Cloud, and a
request may take its time (Téo, 2026-12-22).

- **What an engine needs** (`apps/compute/src/room.ts`, `DEFAULT_NEEDS`), in
  GiB, as `nvidia-smi`, speech.cpp and Docker's limits count, from the
  measures with a margin:
  - DiCoW: 4.5 GiB of the card (3.93 GB, 3.66 GiB, at its peak) and 5 GiB of
    memory (4.3 GB at its peak, `anon`, with its worker and `readable.py`, on
    three clips, measured on the Cloud on 2026-12-22).
  - Nemotron: 4.5 GiB of the card (speech.cpp asks 3.5 GiB beside its
    experts) and 20 GiB of memory (about 14.5 GB resident). 16 would leave
    1.5 GB to the other programs of a machine shared with a full swap. On the
    Cloud, `sysstat` (1,210 readings, 2026-12-13 to 2026-12-22) shows at
    least 20 GB available 92 % of the time, with a wait of 2 h at most; 16 GB
    97 % of the time, 50 min at most.
  - Each can be set: `SONDINE_COMPUTE_ROOM_DICOW`,
    `SONDINE_COMPUTE_ROOM_NEMOTRON` (`card,memory`, in GiB).
- **What is free,** read every 5 s and before a waiting request looks again:
  the first card's free memory (`nvidia-smi`), and the memory the server may
  still take, the smaller of the machine's `MemAvailable` and its container's
  cgroup limit less what it uses, its file cache aside, active and inactive:
  the kernel takes either back, and weights read twice sit in the active one. The engine this server has loaded gives its room back
  before the other loads: it counts as free for that one.
- **Before any audio leaves.** An `asr` opening for an engine that is not
  loaded and does not fit is refused with `busy`: the Mac reads `server_busy`,
  keeps its audio, says « le serveur est occupé » and asks again later. An
  engine already loaded needs no more room.
- **A request already sent** when the room went (the card filled between the
  opening and the audio, or the engine failed to load, or ran out of card,
  `cuda-oom`) stays `queued`, its audio kept in memory, and waits; an engine
  that failed to load is not tried again for a minute. Requests take their
  turns as before, but one whose engine fits goes before those that wait:
  a Nemotron request waiting for memory never holds back a DiCoW one.
- **Not forever.** A request that waited 20 minutes (`SONDINE_COMPUTE_ROOM_WAIT_MIN`,
  under 30) is forgotten, and its Mac reads `server_busy` and sends it again
  later: a Mac gives a request up after 30 minutes without a change
  (`STALLED_MS`), and would count that as the network's fault.
  The 20 minutes count from its first wait, over every try: an engine that
  never loads for another reason (a damaged file, Python's own error) gives
  the request back in time, its audio wiped, rather than trying it every
  minute for six hours while its Mac sees `running` and `queued` alternate.
- **Unread, as before.** Where neither the card nor the memory can be read
  (no `nvidia-smi`, another system), or with `SONDINE_COMPUTE_ROOM=off`, every
  engine is tried, and one that does not load is forgotten as before.
- **The log says why,** in fixed words and nothing of whose: `busy-for-room`
  (an opening refused) and `waiting-for-room` (a request in line), each with
  the engine's id and what is short, `card`, `memory` or `load`; then
  `room-found` or `room-gave-up`, with the engine's id.
- **A Mac 0.27** needs nothing new: `busy` and a forgotten session were
  already `server_busy` to it, and `queued` a state it waits through.

### A pinned image

`dicow-worker/constraints.txt` holds every package of the venv as it ran on
the Cloud on 2026-12-17 (torch 2.11.0+cu128, transformers 4.55.0, pip
26.3.1), and `Dockerfile.dicow` installs under it: the same image at each
build.

## Cost

- **VRAM / RAM (`sondine-compute`):** ~3.93 GB peak VRAM (BF16), zero MoE CPU
  offload, 8 GB container memory limit (`compose.dicow.yaml`) against 24 GB
  for Nemotron 30B (`compose.yaml`).
- **Readable text:** on the Cloud's server (i7-14700KF, two threads, a load
  average of 35 from other work), 6 to 15 s for 20 min of conversation, loading
  included, and 509 MB at the peak; on an M2, 3 to 8 s and 776 MB. For the time of
  the request only, once DiCoW is loaded, so not at the peak of its loading, which
  can reach the 8 GB limit by itself: `memory.peak` tells nothing of it. Read
  `memory.current`, and `oom_kill` in `memory.events`, during a transcription.
- **The same weights mark 4.8 % of the words otherwise on x86 than on ARM**
  (37,012 words of SUMM-RE and ICSI). Neither is closer to the model before its
  int8 (8.2 and 8.1 % of the words), and against FLEURS's own punctuation
  each mark's F1 is within 5 points, now above, now below, in the five languages. The words are the same everywhere.
- **Throughput:** ~27.6× real time on an idle RTX 5080 (`Nemotron-3-Diarization`
  at ~167–1,454× sequentially before DiCoW); 5.8× on the Cloud's shared,
  loaded machine with its marks (2026-12-22), against 3.7× for Nemotron.
- **Desktop client:** no always-on cost and no UI change. One more handshake
  per Cloud request, and the run's engine updated when the pass ends.
  Already-installed Macs use the server with no update.
- **Dependencies:** no new Node/Electron runtime dependency; Python/PyTorch
  stays confined to the optional `apps/compute/Dockerfile.dicow` server image.

## Consequences

- Self-hosted and Cloud compute operators can serve near-Nemotron quality
  (`18.33 %` vs `17.90 %` tcpWER) with 99-language support on 6–8 GB+ NVIDIA
  GPUs without 24 GB RAM headroom or client updates.
- A Mac from this decision on records the engine that really ran; a Mac 0.27
  still records Nemotron for a DiCoW transcript.
- What DiCoW gives up against Nemotron: word times are estimated, spread over
  each segment in proportion to the words' length (`synthesize_tokens`), and a
  request has one language, detected on its most active 30 seconds
  (`detect_meeting_language`).
- Open follow-ups: measure far-field / non-French accuracy on the golden split;
  evaluate native FDDT support (GGUF / MLX) for local macOS Macs under 32 GB.
