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
| Qwen3-ASR 1.7B, speech regions cut at voice changes     | 30.2 % | 2.4 GB         |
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

| Model                                            | Size    | License     | For             |
| ------------------------------------------------ | ------- | ----------- | --------------- |
| Qwen3-ASR 1.7B Q8_0 (`81e2423`)                  | 2.18 GB | Apache-2.0  | 16 GB and more  |
| Nemotron-3-Diarization 99M Q8_0 (`9096d41`)      | 0.11 GB | OpenMDW-1.1 | every light Mac |
| Parakeet TDT 0.6B v3 (live text's, if installed) | 1.26 GB | CC-BY-4.0   | under 16 GB     |

Under 16 GB the download is 0.1 GB when the live text's Parakeet is
already installed, about 1.4 GB otherwise: Parakeet is a download too, never
bundled. Core names the models a Mac needs (`ModelsStatus.light`), from its
memory: the window never guesses.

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
On 16 GB the two would not fit together (2.4 GB and 6.3 GB, beside the user's
apps). With Qwen3-ASR and with Parakeet alike: the light engine's state is its
own hold, so on 8 GB it gives back its hold on Parakeet's shared worker (which
near-live text may keep loaded) and counts as unloaded.

**One engine at a time, and its processes with it.** The light engine owns
the cancellation of its whole request: its unload stops the diarizer and the
text engine, and resolves once both processes have exited. Qwen3-ASR's worker
starts only after the diarization and stops before the next, so the two
models never share memory; while the diarizer runs, it is the process core
samples. Its unload is one for every caller: it says « unloading », with the
text worker's pid, until that worker is gone, and a load begun before it
never takes the hold back. A diarizer whose process exited but whose pipes a
leftover process keeps open settles after 2 s. An engine replaced by a change
of mode or of file stays listed for the queue (idle unload, the journal's
exclusion) until its unload has ended; a job that held it stops (put back in
the queue, not failed), checks the choice again after each wait, and unloads
it as it ends, so nothing loads a replaced engine again.

**No trace on Qwen3-ASR.** A trace never loads an engine (ADR 016); each
light request on Qwen3-ASR starts its worker again after the diarization. Its
resources say so (`tracesWhenWarm: false`), so traces wait for another
engine; Parakeet's light pass, whose worker stays, takes them as before.

## Cost

- The always-on path does not change: no new process, no capture or VAD
  change. The engine provider reads one more setting (one SQLite row) when
  the queue asks which engine to use; Parakeet's provider holds a fourth
  handle, which spawns nothing until a light pass runs.
- While a local transcription job runs, the queue checks once a second that
  its engine is still the chosen one: a timer at 1 Hz that reads the compute
  setting's SQLite row twice (where, then which mode) and looks up the
  installed models in memory. None when idle: the timer lives and dies with
  the job. Deduced from the code, not measured.
- The app's cycle on Téo's M5 (a load, then two meetings of 37 min in all,
  load 6): every child process summed, 2.41 GB at the peak, the diarizer
  and Qwen3-ASR never running together; 7.7× real time.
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
