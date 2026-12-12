# 065 — DiCoW + Nemotron-3-Diarization as a lightweight compute engine

Status: Proposed — 2026-12-12. Extends ADR 040 (remote compute servers) with a
second pinned engine meeting ADR 018's 2-point revisit bar on SUMM-RE.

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
- **Zero client changes (drop-in on Noise protocol v1).** `apps/compute/src/server.ts`
  and `packages/engines/src/remote/*` stay untouched. Existing Sondine Macs keep
  connecting over the exact same Noise v1 handshake without any client update;
  only the server's worker backend switches when `SONDINE_COMPUTE_ENGINE=dicow`
  is set, and results carry `runtime: "dicow-worker 1"`.
- **No change to local macOS desktop yet.** `speech.cpp` and `transcribe.cpp`
  do not implement DiCoW's diagonal FDDT layers yet, and Sondine does not ship
  a Python runtime inside the macOS App Sandbox. Adding diagonal FDDT to a
  native GGUF/MLX runtime for Mac local transcription is deferred to a separate
  decision.

## Cost

- **VRAM / RAM (`sondine-compute`):** ~3.93 GB peak VRAM (BF16), zero MoE CPU
  offload, 8 GB container memory limit (`compose.dicow.yaml`) against 24 GB
  for Nemotron 30B (`compose.yaml`).
- **Throughput:** ~27.6× real time on an idle RTX 5080 (`Nemotron-3-Diarization`
  at ~167–1,454× sequentially before DiCoW).
- **Desktop client:** zero changes, zero always-on cost, zero UI/DB/protocol
  changes; already-installed Macs use the server immediately with no update.
- **Dependencies:** no new Node/Electron runtime dependency; Python/PyTorch
  stays confined to the optional `apps/compute/Dockerfile.dicow` server image.

## Consequences

- Self-hosted and Cloud compute operators can serve near-Nemotron quality
  (`18.33 %` vs `17.90 %` tcpWER) with 99-language support on 6–8 GB+ NVIDIA
  GPUs without 24 GB RAM headroom or client updates.
- Transcript results carry `runtime: "dicow-worker 1"` while keeping the
  existing remote client wire contract unchanged.
- Open follow-ups: measure far-field / non-French accuracy on the golden split;
  evaluate native FDDT support (GGUF / MLX) for local macOS Macs under 32 GB.
