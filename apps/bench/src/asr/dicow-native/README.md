# Native DiCoW (`whisper.cpp` Metal) Prototype

Standalone prototype for running `BUT-FIT/DiCoW_v3_3_large` (CC-BY-4.0, revision `e4198692189ff6058eaa1e7b63401911e0d78974`) natively on Apple Silicon via a patched `whisper.cpp` (`v1.8.3`, commit `2eeeba56e9edd762b4b38467bab96c2517163158`), paired sequentially with `speech.cpp` 0.9.3 (`Nemotron-3-Diarization-99M-Q8_0.gguf`).

This directory is a benchmark prototype outside the desktop app (`apps/desktop/` and `packages/` are untouched).

## Files

- `dicow-whisper-cpp.patch`: patch against `whisper.cpp` `v1.8.3` adding:
  - 33 diagonal FDDT layers (`encoder.initial_fddt` + `encoder.blocks.0..31.fddt`, kept in F32 during quantization) and 4-channel 50 Hz STNO input (`whisper_set_stno`);
  - `WhisperTimeStampLogitsProcessorCustom` immediate `<|endoftext|>` rule at step 0, strict-increasing segment end timestamps, full `448`-token context limit (`n_max`), exact `ggml_gelu_erf`, and `generation.py`-matching segment boundary slicing and rollback;
  - targeted anti-loop guard triggering only when a 30 s window hits `n_max` without `<|endoftext|>` or exceeds Whisper's `gzip` compression ratio (`> 2.4`), retrying at `T = 0.2..1.0` and falling back to cutting the repeated n-gram (keeping the first occurrence), with structured event logging;
  - silent-window skipping (`(speaker, 30 s)` windows where target + overlap activity is zero);
  - Flash Attention in the encoder and decoder self-attention alongside `WHISPER_AHEADS_LARGE_V3` DTW word timestamps (cross-attention uses standard matmul only when DTW is enabled).
- `fetch-and-build.sh`: clones pinned `whisper.cpp` `v1.8.3` into an external work directory, verifies the commit hash, applies `dicow-whisper-cpp.patch`, and builds `libwhisper.a`, `whisper-quantize`, and `sondine-dicow-cli` with Metal enabled.
- `convert-dicow-to-ggml.py`: converts the Hugging Face `BUT-FIT/DiCoW_v3_3_large` safetensors checkpoint to `whisper.cpp` GGML FP16 format without the unused 82.8 M-parameter CTC head (`ctc_head` / `lm_head_ctc`), embedding Slaney `mel_128` filters and packing each diagonal FDDT layer into `[4, 1280]` F32 weight/bias tensors.
- `dicow-cli.cpp`: CLI runner (`sondine-dicow-cli`) reading raw 16 kHz mono PCM16 + `speech diarize --format json` output, computing the log-mel spectrogram once per meeting, detecting language on the most active 30 s window (all-target STNO), running each speaker sequentially with pure greedy decoding (`n_max_text_ctx = 0`, `temperature_inc = 0`), and emitting scorable JSON with DTW word timestamps.
- `run-bench.py`: end-to-end SUMM-RE benchmark harness chaining `speech diarize` (exits completely before DiCoW loads) and `sondine-dicow-cli` under `/usr/bin/time -l`, then scoring with Sondine `fr-norm/1` + MeetEval `0.4.3` (`tcpWER`, `cpWER`, `WER`) and the `2026-11-09` word-timing metrics.

## Usage (outside the repository)

```bash
# 1. Fetch pinned whisper.cpp v1.8.3, apply patch, build CLI + quantizer
./apps/bench/src/asr/dicow-native/fetch-and-build.sh /path/to/workdir

# 2. Convert HF DiCoW checkpoint to FP16 GGML (no CTC head)
python3 apps/bench/src/asr/dicow-native/convert-dicow-to-ggml.py \
  /path/to/DiCoW_v3_3_large \
  /path/to/ggml-dicow-v3.3-large-f16.bin

# 3. Quantize to Q8_0 or Q5_0 (FDDT layers stay F32)
/path/to/workdir/bin/whisper-quantize \
  /path/to/ggml-dicow-v3.3-large-f16.bin \
  /path/to/ggml-dicow-v3.3-large-q8_0.bin q8_0

# 4. Run SUMM-RE benchmark harness
python3 apps/bench/src/asr/dicow-native/run-bench.py \
  --dicow-bin /path/to/workdir/bin/sondine-dicow-cli \
  --model /path/to/ggml-dicow-v3.3-large-q8_0.bin \
  --speech /path/to/speech \
  --diarizer /path/to/Nemotron-3-Diarization-99M-Q8_0.gguf \
  --corpus /path/to/corpora/summre-test \
  --out-dir /path/to/results/native-q8_0 \
  --threads 4
```
