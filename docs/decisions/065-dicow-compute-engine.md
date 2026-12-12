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
- **Remote negotiation (protocol v1 compatible).** `packages/engines/src/remote`
  replaces its single hardcoded Nemotron check with an allowlist
  (`REMOTE_ENGINES`: `nemotron` and `dicow`). `hello` accepts any allowlisted
  engine and refuses anything else with `server_mismatch`. `createRemoteAsrEngine`
  tries its default engine first (zero extra round-trips on Nemotron servers)
  and, on `mismatch`, probes `hello` once to adopt the server's allowlisted
  engine, recording its true `engineId` and `modelSha256` in provenance.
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
- **Desktop client:** zero always-on cost, zero UI/DB changes, zero extra HTTP
  round-trip when talking to Nemotron servers, one cached `hello` on first
  mismatch when talking to a DiCoW server.
- **Dependencies:** no new Node/Electron runtime dependency; Python/PyTorch
  stays confined to the optional `apps/compute/Dockerfile.dicow` server image.

## Consequences

- Self-hosted and Cloud compute operators can serve near-Nemotron quality
  (`18.33 %` vs `17.90 %` tcpWER) with 99-language support on 6–8 GB+ NVIDIA
  GPUs without 24 GB RAM headroom.
- Transcript provenance records `engineId: "dicow-v3.3-large-nemotron-diar:own"`
  (or `:beta`) and the composite pinned `DICOW_MODEL_SHA256`.
- Open follow-ups: measure far-field / non-French accuracy on the golden split;
  evaluate native FDDT support (GGUF / MLX) for local macOS Macs under 32 GB.
