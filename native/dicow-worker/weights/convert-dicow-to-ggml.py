#!/usr/bin/env python3
"""Convert BUT-FIT/DiCoW_v3_3_large (safetensors) to whisper.cpp GGML FP16 format.

- Pure numpy + safetensors (no PyTorch dependency).
- Strips the unused 82.8 M CTC head (lm_head, additional_self_attention_layer, subsample_conv1/2).
- Packs the 33 diagonal FDDT layers (initial_fddt + fddts[0..31]) as [4, 1280] F32 tensors
  (stored as GGML ne=[4, 1280] so ggml_mul_mat(fddt, stno[4, n_ctx]) yields [1280, n_ctx]).
- Writes exact Slaney 128-bin mel filters matching OpenAI Whisper / WhisperFeatureExtractor.
"""
from __future__ import annotations

import argparse
import json
import struct
from pathlib import Path

import numpy as np
from safetensors import safe_open

CONV_MAP = {
    "self_attn.k_proj": "attn.key",
    "self_attn.q_proj": "attn.query",
    "self_attn.v_proj": "attn.value",
    "self_attn.out_proj": "attn.out",
    "self_attn_layer_norm": "attn_ln",
    "encoder_attn.q_proj": "cross_attn.query",
    "encoder_attn.k_proj": "cross_attn.key",
    "encoder_attn.v_proj": "cross_attn.value",
    "encoder_attn.out_proj": "cross_attn.out",
    "encoder_attn_layer_norm": "cross_attn_ln",
    "fc1": "mlp.0",
    "fc2": "mlp.2",
    "final_layer_norm": "mlp_ln",
    "encoder.layer_norm.bias": "encoder.ln_post.bias",
    "encoder.layer_norm.weight": "encoder.ln_post.weight",
    "encoder.embed_positions.weight": "encoder.positional_embedding",
    "decoder.layer_norm.bias": "decoder.ln.bias",
    "decoder.layer_norm.weight": "decoder.ln.weight",
    "decoder.embed_positions.weight": "decoder.positional_embedding",
    "decoder.embed_tokens.weight": "decoder.token_embedding.weight",
}

CTC_UNUSED_PARTS = (
    "lm_head",
    "additional_self_attention_layer",
    "additional_layer",
    "subsample_conv1",
    "subsample_conv2",
)

STNO_CHANNELS = ("silence_linear", "target_linear", "non_target_linear", "overlap_linear")


def bytes_to_unicode() -> dict[int, str]:
    bs = (
        list(range(ord("!"), ord("~") + 1))
        + list(range(ord("¡"), ord("¬") + 1))
        + list(range(ord("®"), ord("ÿ") + 1))
    )
    cs = bs[:]
    n = 0
    for b in range(2**8):
        if b not in bs:
            bs.append(b)
            cs.append(2**8 + n)
            n += 1
    return dict(zip(bs, [chr(c) for c in cs]))


def slaney_mel_filters(sr: int = 16_000, n_fft: int = 400, n_mels: int = 128) -> np.ndarray:
    """Exact Slaney-scale mel filterbank matching librosa / OpenAI Whisper mel_filters.npz."""
    fmin = 0.0
    fmax = sr / 2.0
    f_sp = 200.0 / 3.0
    min_log_hz = 1000.0
    min_log_mel = (min_log_hz - 0.0) / f_sp
    logstep = np.log(6.4) / 27.0

    def hz_to_mel(freq: np.ndarray | float) -> np.ndarray:
        f = np.asarray(freq, dtype=np.float64)
        m = f / f_sp
        mask = f >= min_log_hz
        m = np.where(mask, min_log_mel + np.log(np.maximum(f, 1e-12) / min_log_hz) / logstep, m)
        return m

    def mel_to_hz(mel: np.ndarray) -> np.ndarray:
        m = np.asarray(mel, dtype=np.float64)
        f = f_sp * m
        mask = m >= min_log_mel
        f = np.where(mask, min_log_hz * np.exp(logstep * (m - min_log_mel)), f)
        return f

    fftfreqs = np.linspace(0.0, sr / 2.0, n_fft // 2 + 1, dtype=np.float64)
    mel_pts = np.linspace(float(hz_to_mel(fmin)), float(hz_to_mel(fmax)), n_mels + 2, dtype=np.float64)
    hz_pts = mel_to_hz(mel_pts)
    fdiff = np.diff(hz_pts)
    ramps = hz_pts[:, None] - fftfreqs[None, :]

    weights = np.zeros((n_mels, n_fft // 2 + 1), dtype=np.float64)
    for i in range(n_mels):
        lower = -ramps[i] / fdiff[i]
        upper = ramps[i + 2] / fdiff[i + 1]
        weights[i] = np.maximum(0.0, np.minimum(lower, upper))

    # Slaney area normalization
    enorm = 2.0 / (hz_pts[2 : n_mels + 2] - hz_pts[:n_mels])
    weights *= enorm[:, None]
    return weights.astype(np.float32)


def write_tensor(fout, name: str, data: np.ndarray, force_f32: bool, use_f16: bool) -> int:
    if force_f32 or not use_f16:
        arr = np.ascontiguousarray(data, dtype=np.float32)
        ftype = 0
    else:
        arr = np.ascontiguousarray(data, dtype=np.float16)
        ftype = 1
    n_dims = arr.ndim
    name_bytes = name.encode("utf-8")
    fout.write(struct.pack("iii", n_dims, len(name_bytes), ftype))
    for i in range(n_dims):
        fout.write(struct.pack("i", arr.shape[n_dims - 1 - i]))
    fout.write(name_bytes)
    arr.tofile(fout)
    return arr.nbytes


def main() -> None:
    ap = argparse.ArgumentParser(description="Convert DiCoW v3.3 large safetensors to whisper.cpp GGML")
    ap.add_argument("model_dir", type=Path, help="Local BUT-FIT/DiCoW_v3_3_large directory")
    ap.add_argument("output_file", type=Path, help="Output GGML binary path (e.g. ggml-dicow-v3.3-large-f16.bin)")
    ap.add_argument("--f32", action="store_true", help="Write F32 instead of F16 weights")
    ap.add_argument("--mel-filters", type=Path, default=None, help="Optional mel_filters.npz to verify/use")
    args = ap.parse_args()

    dir_model = args.model_dir
    use_f16 = not args.f32
    hparams = json.loads((dir_model / "config.json").read_text(encoding="utf-8"))
    vocab = json.loads((dir_model / "vocab.json").read_text(encoding="utf-8"))

    n_vocab = int(hparams["vocab_size"])
    n_audio_ctx = int(hparams["max_source_positions"])
    n_audio_state = int(hparams["d_model"])
    n_audio_head = int(hparams["encoder_attention_heads"])
    n_audio_layer = int(hparams["encoder_layers"])
    n_text_ctx = int(hparams.get("max_target_positions", 448))
    n_text_state = int(hparams["d_model"])
    n_text_head = int(hparams["decoder_attention_heads"])
    n_text_layer = int(hparams["decoder_layers"])
    n_mels = int(hparams["num_mel_bins"])

    filters = slaney_mel_filters(sr=16_000, n_fft=400, n_mels=n_mels)
    if args.mel_filters is not None:
        ref_f = np.load(args.mel_filters)[f"mel_{n_mels}"]
        max_diff = float(np.max(np.abs(filters - ref_f)))
        print(f"Mel filter verification vs {args.mel_filters.name}: max_abs_diff={max_diff:.2e}")
        assert max_diff < 1e-5, f"mel filter mismatch: {max_diff}"

    # Load all tensors from safetensors shards
    all_tensors: dict[str, np.ndarray] = {}
    shards = sorted(dir_model.glob("*.safetensors"))
    assert shards, f"No .safetensors files in {dir_model}"
    for sf in shards:
        with safe_open(str(sf), framework="numpy", device="cpu") as f:
            for k in f.keys():
                all_tensors[k] = f.get_tensor(k)

    args.output_file.parent.mkdir(parents=True, exist_ok=True)
    with open(args.output_file, "wb") as fout:
        # 1. GGML magic + hparams
        fout.write(struct.pack("i", 0x67676D6C))
        fout.write(struct.pack("i", n_vocab))
        fout.write(struct.pack("i", n_audio_ctx))
        fout.write(struct.pack("i", n_audio_state))
        fout.write(struct.pack("i", n_audio_head))
        fout.write(struct.pack("i", n_audio_layer))
        fout.write(struct.pack("i", n_text_ctx))
        fout.write(struct.pack("i", n_text_state))
        fout.write(struct.pack("i", n_text_head))
        fout.write(struct.pack("i", n_text_layer))
        fout.write(struct.pack("i", n_mels))
        fout.write(struct.pack("i", 1 if use_f16 else 0))

        # 2. Mel filters
        fout.write(struct.pack("ii", filters.shape[0], filters.shape[1]))
        filters.astype(np.float32).tofile(fout)

        # 3. Vocabulary
        byte_encoder = bytes_to_unicode()
        byte_decoder = {v: k for k, v in byte_encoder.items()}
        fout.write(struct.pack("i", len(vocab)))
        for token_str, _idx in sorted(vocab.items(), key=lambda x: x[1]):
            raw = bytearray(byte_decoder[c] for c in token_str)
            fout.write(struct.pack("i", len(raw)))
            fout.write(raw)

        # 4. Standard Whisper tensors (skipping unused CTC head, tied proj_out, and FDDT handled below)
        total_bytes = 0
        n_written = 0
        n_skipped_ctc = 0
        for src, arr in all_tensors.items():
            if src == "proj_out.weight":
                continue
            if any(part in src for part in CTC_UNUSED_PARTS):
                n_skipped_ctc += 1
                continue
            if "fddt" in src:
                continue

            parts = src.split(".")[1:]  # drop leading "model."
            if len(parts) >= 4 and parts[1] == "layers":
                parts[1] = "blocks"
                subkey = ".".join(parts[3:-1])
                mapped = CONV_MAP[subkey]
                dst_name = ".".join(parts[:3] + [mapped, parts[-1]])
            else:
                joined = ".".join(parts)
                dst_name = CONV_MAP.get(joined, joined)

            data = np.squeeze(arr)
            if dst_name in ("encoder.conv1.bias", "encoder.conv2.bias"):
                data = data.reshape(data.shape[0], 1)

            force_f32 = (
                data.ndim < 2
                or dst_name
                in (
                    "encoder.conv1.bias",
                    "encoder.conv2.bias",
                    "encoder.positional_embedding",
                    "decoder.positional_embedding",
                )
            )
            total_bytes += write_tensor(fout, dst_name, data, force_f32=force_f32, use_f16=use_f16)
            n_written += 1

        # 5. Pack 33 diagonal FDDT layers as [n_audio_state, 4] F32 (GGML ne=[4, n_audio_state])
        def pack_fddt(prefix: str, dst_prefix: str) -> None:
            nonlocal total_bytes, n_written
            w_cols = [all_tensors[f"{prefix}.{ch}.weight"].astype(np.float32) for ch in STNO_CHANNELS]
            b_cols = [all_tensors[f"{prefix}.{ch}.bias"].astype(np.float32) for ch in STNO_CHANNELS]
            # shape [n_audio_state, 4] -> written to GGML as ne[0]=4, ne[1]=n_audio_state
            w_mat = np.stack(w_cols, axis=1)
            b_mat = np.stack(b_cols, axis=1)
            assert w_mat.shape == (n_audio_state, 4)
            assert b_mat.shape == (n_audio_state, 4)
            total_bytes += write_tensor(fout, f"{dst_prefix}.weight", w_mat, force_f32=True, use_f16=use_f16)
            total_bytes += write_tensor(fout, f"{dst_prefix}.bias", b_mat, force_f32=True, use_f16=use_f16)
            n_written += 2

        pack_fddt("model.encoder.initial_fddt", "encoder.initial_fddt")
        for il in range(n_audio_layer):
            pack_fddt(f"model.encoder.fddts.{il}", f"encoder.blocks.{il}.fddt")

    print(
        f"Wrote {args.output_file}: {n_written} tensors ({total_bytes / 1e9:.3f} GB weights, "
        f"skipped {n_skipped_ctc} unused CTC tensors, +66 diagonal FDDT F32 tensors)."
    )


if __name__ == "__main__":
    main()
