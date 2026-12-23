#!/usr/bin/env python3
"""Resident DiCoW + Nemotron-3-Diarization worker speaking speech.cpp protocol 3.

Invoked by `@sondine/engines` (`createDicowEngine`) as:
    python3 worker.py worker <diarizer.gguf> --device <gpu|cpu|auto> --threads <N>

Environment:
    SONDINE_DICOW_SPEECH    Path to speech.cpp executable (for `speech diarize`)
    SONDINE_DICOW_MODEL     Local directory or HF repo id (default BUT-FIT/DiCoW_v3_3_large)
    SONDINE_DICOW_REVISION  Pinned HF revision (default e4198692189ff6058eaa1e7b63401911e0d78974)
    SONDINE_DICOW_READABLE       Folder of the capitals and punctuation model (q8.onnx, sp.model); none: text as DiCoW writes it
    SONDINE_DICOW_READABLE_SIZE  large | small: which of the two models the folder holds
    SONDINE_DICOW_DTYPE     bf16 | fp16 | fp32 (default bf16 on CUDA, fp32 on CPU)

Privacy: never writes audio or transcript text to disk or stderr.
"""
from __future__ import annotations

import argparse
import base64
import itertools
import json
import math
import os
import queue
import re
import struct
import subprocess
import sys
import threading
from collections.abc import Sequence
from pathlib import Path
from typing import Any

# Support arbitrary container UIDs (--user UID:GID) not listed in /etc/passwd:
# torch._inductor calls getpass.getuser() unless USER/TORCHINDUCTOR_CACHE_DIR are set.
os.environ.setdefault("USER", "sondine")
os.environ.setdefault("TORCHINDUCTOR_CACHE_DIR", "/tmp/torchinductor")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")

import numpy as np
import torch
import torch.nn.functional as F
from transformers import AutoFeatureExtractor, AutoModelForSpeechSeq2Seq, AutoTokenizer

# readable.py and hyphens.py go beside this file, together: a server that mounts
# them over its image mounts both (README.md). Without one, the worker says so.
try:
    from readable import Readable
except ModuleNotFoundError as missing:
    if missing.name not in ("readable", "hyphens"):
        raise
    MISSING_FILE: str | None = f"{missing.name}.py"
else:
    MISSING_FILE = None

PROTOCOL_VERSION = 3
WORKER_VERSION = "1"
DEFAULT_MODEL = "BUT-FIT/DiCoW_v3_3_large"
DEFAULT_REVISION = "e4198692189ff6058eaa1e7b63401911e0d78974"
SAMPLE_RATE = 16_000
STNO_HZ = 50.0  # 20 ms per encoder frame
WINDOW_FRAMES = 1500  # Whisper's 30 s, in encoder frames
# The language, chosen as the Mac's worker chooses it (native/dicow-worker/dicow-turns.c):
# on this many windows at most, a further one only with 3 s of voice in it.
LANGUAGE_WINDOWS = 3
LANGUAGE_MIN_FRAMES = 150
# How many times more probable than any other language English has to be. The model leans
# to it without hearing it, and nearly every wrong language was English
# (bench/results/dicow-language-2026-12-22.md).
ENGLISH_ODDS = 20.0

_stdout_lock = threading.Lock()


def emit(payload: dict[str, Any]) -> None:
    line = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    with _stdout_lock:
        sys.stdout.write(line + "\n")
        sys.stdout.flush()


def emit_fatal(code: str, message: str) -> None:
    emit({"type": "fatal", "error": {"code": code, "message": message}})


class DiarizeError(RuntimeError):
    """`speech diarize` failed: `diarize_exit` (it exited with an error) or `diarize_output`."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


# What a failure says, in fixed words (apps/compute/src/sessions.ts logs the
# code, worker-engine.ts maps it to a reason): never the exception's text,
# which may quote a path or what was heard.
FAILURE_MESSAGES = {
    "cuda_oom": "the card ran out of memory",
    "cuda_error": "the card failed",
    "diarize_exit": "speech diarize exited with an error",
    "diarize_output": "speech diarize wrote no usable output",
    "inference_failed": "the model failed",
    "model_load": "the model did not load",
}


def failure_code(exc: BaseException, loading: bool = False) -> str:
    """The fixed code of an exception, from its type and words matched, never quoted."""
    if isinstance(exc, DiarizeError):
        return exc.code
    text = str(exc)
    if isinstance(exc, torch.cuda.OutOfMemoryError) or re.search(r"out of memory", text, re.I):
        return "cuda_oom"
    if re.search(r"\bCUDA\b|\bcuDNN\b|\bCUBLAS\b|device-side assert", text, re.I):
        return "cuda_error"
    return "model_load" if loading else "inference_failed"


def emit_failure(req_id: str, code: str) -> None:
    emit({"type": "error", "id": req_id, "error": {"code": code, "message": FAILURE_MESSAGES[code]}})


def wave_bytes(pcm16_bytes: bytes, sample_rate: int = SAMPLE_RATE) -> bytes:
    """Wrap raw mono little-endian PCM16 bytes in a 44-byte RIFF WAVE header."""
    data_len = len(pcm16_bytes)
    header = struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF",
        36 + data_len,
        b"WAVE",
        b"fmt ",
        16,
        1,
        1,
        sample_rate,
        sample_rate * 2,
        2,
        16,
        b"data",
        data_len,
    )
    return header + pcm16_bytes


def language_windows(voiced: Sequence[bool]) -> list[int]:
    """First frames of the windows the language is heard on, from the frames where any voice speaks:
    the most active 30 s, then the most active 30 s that overlap none chosen before."""
    width = min(WINDOW_FRAMES, len(voiced))
    until = [0, *itertools.accumulate(int(v) for v in voiced)]
    active = [until[start + width] - until[start] for start in range(len(voiced) - width + 1)]
    chosen: list[int] = []
    while len(chosen) < LANGUAGE_WINDOWS:
        apart = (start for start in range(len(active)) if all(abs(start - other) >= width for other in chosen))
        best = max(apart, key=active.__getitem__, default=None)
        if best is None or active[best] < (LANGUAGE_MIN_FRAMES if chosen else 1):
            break
        chosen.append(best)
    return chosen


def choose_language(windows: Sequence[dict[str, float]]) -> str:
    """The language to write a request in, from the log-probability of each on each window."""
    lean = math.log(ENGLISH_ODDS)
    return max(windows[0], key=lambda lang: sum(window[lang] - (lean if lang == "en" else 0.0) for window in windows))


def create_lower_uppercase_mapping(tokenizer: Any) -> None:
    """Required by DiCoW's custom Whisper decoder."""
    tokenizer.upper_cased_tokens = {}
    vocab = tokenizer.get_vocab()
    for token, index in vocab.items():
        if len(token) < 1:
            continue
        if token[0] == "\u0120" and len(token) > 1:
            lower = token[0] + token[1].lower() + (token[2:] if len(token) > 2 else "")
        else:
            lower = token[0].lower() + token[1:]
        if lower != token:
            lower_idx = vocab.get(lower)
            if lower_idx is not None:
                tokenizer.upper_cased_tokens[lower_idx] = index


def build_diarization_mask(
    turns_by_speaker: list[list[tuple[float, float]]],
    num_frames: int,
) -> torch.Tensor:
    mask = torch.zeros((len(turns_by_speaker), num_frames), dtype=torch.float32)
    for i, spk_turns in enumerate(turns_by_speaker):
        for st, en in spk_turns:
            f0 = max(0, min(num_frames, int(round(st * STNO_HZ))))
            f1 = max(0, min(num_frames, int(round(en * STNO_HZ))))
            if f1 > f0:
                mask[i, f0:f1] = 1.0
    return mask


def get_stno_mask(diar_mask: torch.Tensor, s_index: int) -> torch.Tensor:
    """4-channel STNO mask: [0] silence, [1] target, [2] non-target, [3] overlap."""
    n_spk = diar_mask.shape[0]
    sil = (1.0 - diar_mask).prod(dim=0)
    if n_spk > 1:
        other = torch.ones((n_spk,), dtype=torch.bool)
        other[s_index] = False
        others_silent = (1.0 - diar_mask[other]).prod(dim=0)
    else:
        others_silent = torch.ones_like(sil)
    target = diar_mask[s_index] * others_silent
    non_target = (1.0 - diar_mask[s_index]) * (1.0 - others_silent)
    overlap = diar_mask[s_index] - target
    return torch.stack([sil, target, non_target, overlap], dim=0)


def parse_timestamped_text(
    decoded: str,
    speaker_id: int,
    duration_s: float,
) -> list[dict[str, Any]]:
    parts = re.split(r"(<\|[\d.]+\|>)", decoded)
    segs: list[dict[str, Any]] = []
    cur_ts: float | None = None
    cur_txt: list[str] = []

    for part in parts:
        match = re.fullmatch(r"<\|([\d.]+)\|>", part)
        if match:
            ts = float(match.group(1))
            txt = " ".join("".join(cur_txt).split()).strip()
            if cur_ts is not None and txt:
                st = max(0.0, min(cur_ts, duration_s))
                en = max(st, min(ts, duration_s))
                segs.append({"speaker": speaker_id, "start": round(st, 3), "end": round(en, 3), "text": txt})
            cur_ts = ts
            cur_txt = []
        else:
            cur_txt.append(part)

    tail = " ".join("".join(cur_txt).split()).strip()
    if tail:
        st = max(0.0, min(cur_ts or 0.0, duration_s))
        en = max(st, duration_s)
        segs.append({"speaker": speaker_id, "start": round(st, 3), "end": round(en, 3), "text": tail})
    return segs


def synthesize_tokens(segments: list[dict[str, Any]], duration_s: float) -> list[dict[str, Any]]:
    """Distribute proportional word-level timestamps strictly inside each segment."""
    tokens: list[dict[str, Any]] = []
    for seg in segments:
        words = seg["text"].split()
        if not words:
            continue
        st = float(seg["start"])
        en = float(seg["end"])
        span = max(0.0, en - st)
        weights = [max(1, len(w)) for w in words]
        total_w = float(sum(weights))
        cursor = st
        for idx, (word, w) in enumerate(zip(words, weights)):
            if idx == len(words) - 1:
                w_end = min(en, duration_s)
            else:
                w_end = min(en, duration_s, cursor + span * (w / total_w))
            w_start = min(cursor, w_end)
            tokens.append({
                "start": round(w_start, 3),
                "end": round(w_end, 3),
                "text": word if idx == 0 else f" {word}",
            })
            cursor = w_end
    return tokens


class DicowWorker:
    def __init__(
        self,
        diarizer_path: str,
        speech_bin: str,
        model_ref: str,
        revision: str,
        device_arg: str,
        threads: int,
        readable: Readable | None = None,
    ) -> None:
        self.readable = readable
        self.diarizer_path = diarizer_path
        self.speech_bin = speech_bin
        self.device_arg = device_arg
        self.threads = max(1, threads)
        torch.set_num_threads(self.threads)

        use_cuda = device_arg != "cpu" and torch.cuda.is_available()
        self.device = torch.device("cuda" if use_cuda else "cpu")
        dtype_env = os.environ.get("SONDINE_DICOW_DTYPE", "").lower()
        if dtype_env == "fp16" and use_cuda:
            self.dtype = torch.float16
        elif dtype_env == "fp32" or not use_cuda:
            self.dtype = torch.float32
        else:
            self.dtype = torch.bfloat16

        local_dir = Path(model_ref).is_dir()
        load_kwargs: dict[str, Any] = {"trust_remote_code": True}
        if local_dir:
            # transformers 4.55 copies only auto_map targets for local directories,
            # missing transitive relative imports like decoding.py / layers.py.
            import shutil
            from transformers.dynamic_module_utils import HF_MODULES_CACHE

            mod_dir = Path(HF_MODULES_CACHE) / "transformers_modules" / Path(model_ref).resolve().name
            mod_dir.mkdir(parents=True, exist_ok=True)
            for py_file in Path(model_ref).glob("*.py"):
                dst = mod_dir / py_file.name
                if not dst.exists():
                    shutil.copy2(py_file, dst)
        else:
            load_kwargs["revision"] = revision

        self.feature_extractor = AutoFeatureExtractor.from_pretrained(model_ref, **load_kwargs)
        self.tokenizer = AutoTokenizer.from_pretrained(model_ref, **load_kwargs)
        create_lower_uppercase_mapping(self.tokenizer)
        self.model = AutoModelForSpeechSeq2Seq.from_pretrained(
            model_ref,
            torch_dtype=self.dtype,
            **load_kwargs,
        ).to(self.device).eval()
        self.model.set_tokenizer(self.tokenizer)
        if hasattr(self.model, "generation_config") and self.model.generation_config is not None:
            self.model.generation_config.ctc_weight = 0.0
            self.model.generation_config.forced_decoder_ids = None
        if hasattr(self.model.config, "forced_decoder_ids"):
            self.model.config.forced_decoder_ids = None

        self._cancel_lock = threading.Lock()
        self._cancelled_ids: set[str] = set()
        self._active_proc: subprocess.Popen[bytes] | None = None

    def mark_cancelled(self, req_id: str) -> None:
        with self._cancel_lock:
            self._cancelled_ids.add(req_id)
            proc = self._active_proc
        if proc is not None:
            try:
                proc.kill()
            except OSError:
                pass

    def set_active(self, req_id: str, proc: subprocess.Popen[bytes] | None) -> None:
        """The process a cancelled request kills, while it runs; at once if it was cancelled already."""
        with self._cancel_lock:
            self._active_proc = proc
            if proc is not None and req_id in self._cancelled_ids:
                proc.kill()

    def is_cancelled(self, req_id: str) -> bool:
        with self._cancel_lock:
            return req_id in self._cancelled_ids

    def clear_cancelled(self, req_id: str) -> None:
        with self._cancel_lock:
            self._cancelled_ids.discard(req_id)

    def diarize(self, req_id: str, pcm16_bytes: bytes) -> list[tuple[int, float, float]]:
        wav = wave_bytes(pcm16_bytes)
        preferred = os.environ.get("SONDINE_DICOW_DIAR_DEVICE", "").strip().lower()
        if preferred in ("cpu", "gpu", "auto"):
            devices = [preferred]
        elif self.device_arg == "cpu":
            devices = ["cpu"]
        else:
            devices = ["gpu", "cpu"]

        stdout = b""
        returncode = 1
        for diar_device in devices:
            proc = subprocess.Popen(
                [
                    self.speech_bin,
                    "diarize",
                    self.diarizer_path,
                    "--format",
                    "json",
                    "--device",
                    diar_device,
                    "--threads",
                    str(self.threads),
                    "/dev/stdin",
                ],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
            )
            self.set_active(req_id, proc)
            try:
                stdout, _stderr = proc.communicate(input=wav)
            finally:
                self.set_active(req_id, None)

            if self.is_cancelled(req_id):
                return []
            returncode = proc.returncode
            if returncode == 0:
                break

        if returncode != 0:
            raise DiarizeError("diarize_exit")

        text = stdout.decode("utf-8", errors="replace").strip()
        last_line = next((ln for ln in reversed(text.splitlines()) if ln.strip()), "")
        if not last_line:
            raise DiarizeError("diarize_output")
        try:
            parsed = json.loads(last_line)
        except json.JSONDecodeError:
            raise DiarizeError("diarize_output") from None
        segments = parsed.get("segments") if isinstance(parsed, dict) else None
        if not isinstance(segments, list):
            raise DiarizeError("diarize_output")

        turns: list[tuple[int, float, float]] = []
        for seg in segments:
            if not isinstance(seg, dict):
                continue
            st = seg.get("start")
            en = seg.get("end")
            spk = seg.get("speaker")
            if isinstance(st, (int, float)) and isinstance(en, (int, float)) and isinstance(spk, int) and en > st:
                turns.append((spk, float(st), float(en)))
        return turns

    def detect_meeting_language(
        self,
        input_features: torch.Tensor,
        diar_mask: torch.Tensor,
    ) -> str | None:
        """The request's one language, heard on its most active windows with every voice as target."""
        lang_to_id: dict[str, int] = getattr(self.model.generation_config, "lang_to_id", None) or {}
        starts = language_windows((diar_mask.max(dim=0).values > 0.5).tolist())
        if not lang_to_id or not starts:
            return None
        # All-target STNO mask so encoder hears every voice cleanly for language ID
        stno_all = torch.zeros((1, 4, WINDOW_FRAMES), device=self.device, dtype=self.dtype)
        stno_all[:, 1, :] = 1.0
        sot_id = int(self.model.generation_config.decoder_start_token_id)
        decoder_input_ids = torch.tensor([[sot_id]], device=self.device, dtype=torch.long)
        langs = [tag.strip("<|>") for tag in lang_to_id]
        windows: list[dict[str, float]] = []
        for start in starts:
            # Two mel frames an encoder frame. `transcribe` pads a request to 30 s at least.
            with torch.inference_mode():
                out = self.model(
                    input_features=input_features[:, :, start * 2 : (start + WINDOW_FRAMES) * 2],
                    stno_mask=stno_all,
                    decoder_input_ids=decoder_input_ids,
                )
                scores = torch.log_softmax(out.logits[0, 0][list(lang_to_id.values())].float(), dim=-1)
            windows.append(dict(zip(langs, scores.tolist())))
        return choose_language(windows)

    def transcribe(
        self,
        req_id: str,
        pcm16_bytes: bytes,
        speakers: bool,
        timestamps: bool,
        language: str | None,
    ) -> dict[str, Any] | None:
        if self.is_cancelled(req_id):
            return None

        audio = np.frombuffer(pcm16_bytes, dtype="<i2").astype(np.float32) / 32768.0
        duration_s = float(len(audio)) / SAMPLE_RATE
        if len(audio) == 0:
            return {"type": "end", "id": req_id, "text": "", "stop": "complete", "segments": [], "tokens": [], "languages": []}

        # 1. Diarize (if speakers requested), else treat as single speaker 0
        speaker_turns: dict[int, list[tuple[float, float]]] = {}
        if speakers:
            raw_turns = self.diarize(req_id, pcm16_bytes)
            if self.is_cancelled(req_id):
                return None
            for spk, st, en in raw_turns:
                speaker_turns.setdefault(spk, []).append((st, en))

        # Remap speakers to dense 0..K-1 IDs ordered by first appearance
        if speaker_turns:
            ordered = sorted(speaker_turns.items(), key=lambda kv: min(t[0] for t in kv[1]))
            turns_list = [turns for _, turns in ordered]
        else:
            # Fallback for non-diarized mode or very short audio where diarizer emits no turns
            rms = float(np.sqrt(np.mean(audio * audio)))
            if rms < 1e-4:
                return {"type": "end", "id": req_id, "text": "", "stop": "complete", "segments": [], "tokens": [], "languages": []}
            turns_list = [[(0.0, duration_s)]]

        emit({"type": "progress", "id": req_id, "done": 0.1})

        # 2. Extract log-Mel features once for the entire request (even length >= 3000)
        inputs = self.feature_extractor(
            audio,
            sampling_rate=SAMPLE_RATE,
            return_tensors="pt",
            truncation=False,
            padding="longest",
            return_attention_mask=True,
        )
        feat = inputs["input_features"]  # [1, 128, T_mel]
        attn = inputs["attention_mask"]  # [1, T_mel]
        t_mel = int(feat.shape[-1])
        target_mel = max(3000, t_mel + (t_mel % 2))
        if target_mel > t_mel:
            pad_n = target_mel - t_mel
            feat = F.pad(feat, (0, pad_n))
            attn = F.pad(attn, (0, pad_n), value=0)

        num_stno_frames = target_mel // 2
        diar_mask = build_diarization_mask(turns_list, num_stno_frames)
        n_spk = len(turns_list)

        input_features = feat.to(device=self.device, dtype=self.dtype)
        attention_mask = attn.to(device=self.device)

        all_segments: list[dict[str, Any]] = []
        resolved_lang = language
        if resolved_lang is None:
            resolved_lang = self.detect_meeting_language(input_features, diar_mask)
        detected_langs: list[str] = [resolved_lang] if resolved_lang is not None else []

        gen_kwargs: dict[str, Any] = {
            "task": "transcribe",
            "return_timestamps": True,
            "num_beams": 1,
            "condition_on_prev_tokens": False,
        }
        if resolved_lang is not None:
            gen_kwargs["language"] = resolved_lang

        for spk_idx in range(n_spk):
            if self.is_cancelled(req_id):
                return None

            stno = get_stno_mask(diar_mask, spk_idx).unsqueeze(0).to(device=self.device, dtype=self.dtype)
            with torch.inference_mode():
                out_ids = self.model.generate(
                    input_features=input_features,
                    attention_mask=attention_mask,
                    stno_mask=stno,
                    **gen_kwargs,
                )
            seq = out_ids[0]
            decoded = self.tokenizer.decode(seq, skip_special_tokens=True, decode_with_timestamps=True)
            spk_segs = parse_timestamped_text(decoded, speaker_id=spk_idx, duration_s=duration_s)
            all_segments.extend(spk_segs)

            del stno, out_ids
            if self.device.type == "cuda":
                torch.cuda.empty_cache()

            emit({"type": "progress", "id": req_id, "done": round(0.1 + 0.88 * ((spk_idx + 1) / n_spk), 3)})

        if self.is_cancelled(req_id):
            return None

        # 3. Sort chronologically and enforce Sondine's exact output.ts invariants
        all_segments.sort(key=lambda s: (s["start"], s["end"], s["speaker"]))
        # The words' times come from DiCoW's own text: the marks written after move none of them.
        tokens = synthesize_tokens(all_segments, duration_s) if timestamps else None
        readable = readable_reason = None
        if self.readable is not None:
            all_segments, tokens, readable, readable_reason = self.readable.format(
                all_segments,
                tokens,
                resolved_lang,
                lambda proc: self.set_active(req_id, proc),
                lambda: self.is_cancelled(req_id),
            )
            if self.is_cancelled(req_id):
                return None
        if not speakers:
            for seg in all_segments:
                seg["speaker"] = None
        full_text = " ".join(s["text"] for s in all_segments)
        langs = detected_langs

        result: dict[str, Any] = {
            "type": "end",
            "id": req_id,
            "text": full_text,
            "stop": "complete",
            "segments": all_segments,
            "languages": langs,
        }
        if timestamps:
            result["tokens"] = tokens
        if readable is not None:
            result["readable"] = readable
        if readable_reason is not None:
            result["readableReason"] = readable_reason
        return result


def parse_cli() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Sondine DiCoW protocol 3 worker")
    parser.add_argument("command", choices=["worker"])
    parser.add_argument("diarizer_weights", help="Path to Nemotron-3-Diarization GGUF")
    parser.add_argument("--device", default="gpu")
    parser.add_argument("--threads", type=int, default=4)
    return parser.parse_args()


def main() -> int:
    if MISSING_FILE is not None:
        emit_fatal("file_missing", f"{MISSING_FILE} is missing beside worker.py: readable.py and hyphens.py go together")
        return 1
    try:
        args = parse_cli()
    except SystemExit as exc:
        emit_fatal("bad_args", f"invalid worker arguments (exit {exc.code})")
        return 1

    speech_bin = os.environ.get("SONDINE_DICOW_SPEECH", "")
    model_ref = os.environ.get("SONDINE_DICOW_MODEL", DEFAULT_MODEL)
    revision = os.environ.get("SONDINE_DICOW_REVISION", DEFAULT_REVISION)

    readable_folder = os.environ.get("SONDINE_DICOW_READABLE", "")
    readable_size = os.environ.get("SONDINE_DICOW_READABLE_SIZE", "large")

    if not speech_bin or not os.access(speech_bin, os.X_OK):
        emit_fatal("load_failed", "SONDINE_DICOW_SPEECH is missing or not executable")
        return 1
    if not os.path.isfile(args.diarizer_weights):
        emit_fatal("load_failed", "diarizer weights file not found")
        return 1

    try:
        worker = DicowWorker(
            diarizer_path=args.diarizer_weights,
            speech_bin=speech_bin,
            model_ref=model_ref,
            revision=revision,
            device_arg=args.device,
            threads=args.threads,
            readable=Readable(readable_folder, readable_size) if readable_folder else None,
        )
    except Exception as exc:
        code = failure_code(exc, loading=True)
        emit_fatal(code, FAILURE_MESSAGES[code])
        return 1

    emit({"type": "ready", "protocol": PROTOCOL_VERSION, "version": WORKER_VERSION})

    work_queue: queue.Queue[dict[str, Any] | None] = queue.Queue()
    chunks_by_id: dict[str, list[tuple[int, bytes]]] = {}

    def stdin_reader() -> None:
        for raw_line in sys.stdin:
            line = raw_line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except json.JSONDecodeError:
                emit({"type": "error", "error": {"code": "bad_json", "message": "malformed JSON line"}})
                continue
            if not isinstance(msg, dict) or not isinstance(msg.get("type"), str):
                emit({"type": "error", "error": {"code": "bad_message", "message": "missing message type"}})
                continue
            mtype = msg["type"]
            req_id = msg.get("id")
            if mtype == "cancel" and isinstance(req_id, str):
                worker.mark_cancelled(req_id)
                chunks_by_id.pop(req_id, None)
                continue
            if mtype == "chunk" and isinstance(req_id, str) and isinstance(msg.get("pcm"), str):
                seq = int(msg.get("seq", 0))
                try:
                    raw = base64.b64decode(msg["pcm"])
                except Exception:
                    emit({"type": "error", "id": req_id, "error": {"code": "bad_chunk", "message": "invalid base64 pcm"}})
                    continue
                chunks_by_id.setdefault(req_id, []).append((seq, raw))
                continue
            if mtype == "transcribe" and isinstance(req_id, str):
                parts = chunks_by_id.pop(req_id, [])
                parts.sort(key=lambda pair: pair[0])
                pcm_bytes = b"".join(data for _, data in parts)
                work_queue.put({
                    "id": req_id,
                    "pcm": pcm_bytes,
                    "speakers": bool(msg.get("speakers", True)),
                    "timestamps": bool(msg.get("timestamps", True)),
                    "language": msg.get("language") if isinstance(msg.get("language"), str) else None,
                })
                continue
            emit({"type": "error", "id": req_id if isinstance(req_id, str) else None, "error": {"code": "unknown_type", "message": f"unsupported message type {mtype}"}})
        work_queue.put(None)

    reader = threading.Thread(target=stdin_reader, daemon=True)
    reader.start()

    while True:
        job = work_queue.get()
        if job is None:
            break
        req_id = job["id"]
        try:
            res = worker.transcribe(
                req_id=req_id,
                pcm16_bytes=job["pcm"],
                speakers=job["speakers"],
                timestamps=job["timestamps"],
                language=job["language"],
            )
            if res is None or worker.is_cancelled(req_id):
                emit({"type": "cancelled", "id": req_id})
            else:
                emit(res)
        except Exception as exc:
            code = failure_code(exc)
            if worker.device.type == "cuda":
                torch.cuda.empty_cache()
            if worker.is_cancelled(req_id):
                emit({"type": "cancelled", "id": req_id})
            else:
                emit_failure(req_id, code)
            if code == "cuda_error":
                # A CUDA context that failed fails every request after: the
                # engine loads a new worker for the next one.
                os._exit(70)
        finally:
            worker.clear_cancelled(req_id)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
