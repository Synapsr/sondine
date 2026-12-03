# 062 — A light transcription on this Mac, under 32 GB

Status: Accepted — 2026-12-03 (Téo, through the coordinating thread: « oui »
to the proposal, offered at the first run and never switched on for the user,
Parakeet on 8 GB). Amends ADR 018 (a default for Macs under 32 GB), ADR 040
(« Ce Mac » is complete or light) and ADR 028 (« one heavy model » counts the
light transcription on a small Mac).

## Context

The complete transcription, Nemotron 3.5 Transcribe 30B, needs 17 to 19 GB:
a Mac with 8 or 16 GB has no local final transcription, only a server
(ADR 040) or nothing. `bench/results/diarization-coreml-2026-12-03.md`
measured lighter pairs on the eight SUMM-RE meetings:

| Path (speakers from speech.cpp's Sortformer)            | tcpWER | Peak, in a row |
| ------------------------------------------------------- | ------ | -------------- |
| Nemotron 30B, its own speakers                          | 17.9 % | 17–19 GB       |
| Qwen3-ASR 1.7B, speech regions cut at voice changes     | 30.2 % | 2.3 GB         |
| Parakeet 0.6B, the same cut                             | 33.8 % | 1.3 GB         |
| Qwen3-ASR 1.7B, each region to its majority voice (old) | 43.9 % | 2.8 GB         |

The right number of voices in 8 of 8 meetings. Nemotron-3-Diarization in Core
ML gained nothing over speech.cpp's Sortformer (13.8 % against 13.6 % DER);
the gain is the cut at voice changes. ADR 018's rule (a cheaper engine within
2 points) is not met: this is a tier below, not a replacement.

## Decision

**What it is.** On this Mac, the final transcription is complete (Nemotron)
or light. The light one: speech.cpp's Sortformer (Nemotron-3-Diarization 99M)
finds who speaks when over each request; the request's Silero regions are cut
where the main voice changes (an overlap stays with whoever held the floor,
pieces under 0.5 s join the one before); a light engine writes each piece's
text, which takes that piece's voice. Qwen3-ASR 1.7B from 16 GB, in its own
resident worker; Parakeet below, through a fourth handle on its one shared
worker (near-live text, dictations, Sondine's dictation). No word times:
Qwen3-ASR has none, and a piece's words go to its voice whole.

**Where.** Settings › Transcription lists « Ce Mac · transcription
complète », « Ce Mac · transcription légère », « Votre machine » and « Cloud
Sondine ». The choice is `compute.choose({ destination: "device", deviceMode
})`; `deviceMode` is kept beside the destination, so a server chosen later
and given up again finds it. No new procedure, no new usage event.

**When.** Never switched on for the user. The first run, on a Mac too small
for the complete model, shows « Ce Mac · transcription complète » unavailable
(and why), and the light one below it, not picked. Choosing it leads to its
models and their download, which the user starts. On a larger Mac the first
run does not show it; Settings does.

**Models** (user downloads, pinned, sha256-checked, ADR 005 and 016):

| Model                                       | Size    | License     | For             |
| ------------------------------------------- | ------- | ----------- | --------------- |
| Qwen3-ASR 1.7B Q8_0 (`81e2423`)             | 2.18 GB | Apache-2.0  | 16 GB and more  |
| Nemotron-3-Diarization 99M Q8_0 (`9096d41`) | 0.11 GB | OpenMDW-1.1 | every light Mac |
| Parakeet TDT 0.6B v3 (already there)        | 1.26 GB | CC-BY-4.0   | under 16 GB     |

Core names the models a Mac needs (`ModelsStatus.light`), from its memory:
the window never guesses.

**The sandbox.** `speech diarize` has no worker protocol; it runs once per
request, its audio on stdin as a WAVE file (`/dev/stdin`). The speech
helper's sandbox (models read-only) is unchanged: a copy of speech.cpp 0.9.3
signed with the same App Sandbox entitlements could not open a WAVE file by
its path and diarized the same audio from `/dev/stdin` (2026-12-03). Nothing
is written to disk.

**Saying it.** The option's line and the models' step say it is less
precise than the complete one: about one word in three wrong or given to the
wrong voice, against one in five. An episode it transcribed carries a
« Légère » badge, whose tooltip says the same and where to redo it
(« Retranscrire », after choosing another transcription).

**Never beside the journal.** The light engine's resources are `exclusive`:
under `HEAVY_ENGINE_BYTES`, it is still unloaded before the journal's model
loads, and the other way round, as Nemotron is (ADR 028 « One heavy model »).
On 16 GB the two would not fit together (2.3 GB and 6.3 GB, beside the user's
apps).

## Cost

- The always-on path does not change: no new process, no capture or VAD
  change. The engine provider reads one more setting (one SQLite row) when
  the queue asks which engine to use; Parakeet's provider holds a fourth
  handle, which spawns nothing until a light pass runs.
- The final pass, on Téo's M5 in use: Qwen3-ASR 2.26 GB at its peak,
  Sortformer 0.59 GB, one after the other; 4.1× real time for both, under
  a load of up to 478 with 4 GB of swap growth, so a lower bound.
- On a real 16 GB Mac (runner-mac-01, M2, load 8 to 19 from other apps):
  Sortformer 0.59 GB, then Qwen3-ASR 2.34 GB at its peak; 4.3× real time,
  some 14 min per hour of conversation; no swap growth, pressure normal
  (`bench/results/light-transcription-16gb-2026-12-03.md`). Not measured
  beside Sondine running, nor on an 8 GB Mac.

## Consequences

- ADR 018 gains a row: conversations on a Mac under 32 GB.
- A transcript names its engine `light-qwen3-asr-1.7b` or
  `light-parakeet-tdt-0.6b-v3` (`analysis_runs.engine_id`); the diarizer's
  sha256 is in its `engine_config`.
- Not measured: the light pass beside Sondine running on a 16 GB Mac, and
  any 8 GB Mac. The bench runs SUMM-RE only, French only.
