"""Trelis streaming-multispeaker-transcription-1 in PyTorch on SUMM-RE, as published and causal.

  reference.py voices  NEMO CORPUS OUT MODE MEETING...            MODE offline | low_latency
  reference.py text    TRELIS SPACE CORPUS OUT POLICY VOICES MEETING... [--language French] [--repeats 3] [--seconds N]

`voices` writes OUT/probs-MODE/MEETING.npy, each voice's activity at 12.5 Hz. `text` reads it and writes
OUT/trelis-POLICY-VOICES/MEETING.json. SPACE holds the published fddt.py (revision 36dd7ba7), whose encoder,
windows, loop guard and word times run unchanged. Prints figures only, never a word.

POLICY
  published   app.py: windows of about 16 s, cut at the quietest point within 2 s, before or after
  MIN-MAX     live: at each step of the diarizer (0.72 s), with only the frames it had given by then, the window
              is cut in the first silence of 0.4 s once it lasts MIN seconds, else at MAX at the quietest point
              of its last 2 s. A window is decoded once, when it is cut.
"""

import argparse
import json
import sys
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

SR = 16_000
FRAME = 1280  # samples of one 12.5 Hz frame
CHUNK, AHEAD = 9, 4  # low_latency: frames per step, frames heard after them
DEVICE = "mps" if torch.backends.mps.is_available() else "cpu"


def pcm(corpus, meeting):
    return np.frombuffer((Path(corpus) / meeting / "mix.pcm").read_bytes(), dtype=np.int16).astype(np.float32) / 32768


def voices(args):
    from transformers import AutoModelForAudioFrameClassification, AutoProcessor

    processor = AutoProcessor.from_pretrained(args.model, local_files_only=True)
    model = AutoModelForAudioFrameClassification.from_pretrained(args.model, local_files_only=True).eval().to(DEVICE)
    out = Path(args.out) / f"probs-{args.mode}"
    out.mkdir(parents=True, exist_ok=True)
    for m in args.meetings:
        wav, t0 = pcm(args.corpus, m), time.time()
        with torch.inference_mode():
            if args.mode == "offline":
                logits = model(**processor(wav, sampling_rate=SR, return_tensors="pt").to(DEVICE)).logits
            else:
                processor.set_streaming_mode(args.mode)
                cache, parts, at, first = None, [], 0, True
                while True:
                    size = processor.num_samples_first_audio_chunk if first else processor.num_samples_per_audio_chunk
                    start = 0 if first else processor.audio_chunk_start(at)
                    last = start + size > len(wav)
                    chunk = processor(wav[start:] if last else wav[start : start + size], sampling_rate=SR, is_streaming=True,
                                      is_first_audio_chunk=first, is_last_audio_chunk=last, return_tensors="pt").to(DEVICE)
                    result = model(**chunk, speaker_cache=cache)
                    cache = result.speaker_cache
                    parts.append(result.logits.cpu())
                    if last:
                        break
                    at, first = at + processor.num_mel_frames_per_step, False
                logits = torch.cat(parts, dim=1)
        p = logits.float().sigmoid()[0].cpu()
        p = p[: p.shape[0] // 8 * 8].view(-1, 8, p.shape[-1]).mean(1).numpy()
        np.save(out / f"{m}.npy", p)
        print(m, args.mode, p.shape, f"{time.time() - t0:.0f} s", flush=True)


def live_cuts(total, probs, low_s, high_s):
    """[(start, end, heard)] in samples; `heard`, the sound that had arrived when the cut was decided."""
    loud = probs.max(axis=1)
    spans, start, n = [], 0, len(loud)
    for known in list(range(CHUNK, n, CHUNK)) + [n]:
        heard = min(total, (known + AHEAD) * FRAME)
        while True:
            cut = None
            if (known - start) * 0.08 >= low_s:
                quiet = 0
                for f in range(start + int(low_s / 0.08), known):
                    quiet = quiet + 1 if loud[f] < 0.3 else 0
                    if quiet == 5:
                        cut = f - 2
                        break
            if cut is None and (known - start) * 0.08 >= high_s:
                end = start + int(high_s / 0.08)
                low = end - 25
                cut = low + int(np.argmin(np.convolve(loud[low:end], np.ones(5) / 5, mode="same")))
            if cut is None:
                break
            spans.append((start * FRAME, cut * FRAME, heard))
            start = cut
    if total - start * FRAME >= int(0.4 * SR):
        spans.append((start * FRAME, total, total))
    return spans


class Trelis:
    def __init__(self, model_dir, space, dtype=torch.bfloat16):
        sys.path.append(str(space))
        import fddt
        from transformers import AutoModelForMultimodalLM, AutoProcessor

        self.fddt, self.dtype, model_dir = fddt, dtype, Path(model_dir)
        self.processor = AutoProcessor.from_pretrained(model_dir, local_files_only=True)
        self.model = AutoModelForMultimodalLM.from_pretrained(
            model_dir, dtype=dtype, attn_implementation="sdpa", local_files_only=True, use_safetensors=True).to(DEVICE).eval()
        cfg = json.loads((model_dir / "fddt_config.json").read_text())
        self.encoder = fddt.PandemoniumQwen3AudioEncoder(
            self.model.model.audio_tower, self.model.model.multi_modal_projector, stno_start_layer=cfg["stno_start_layer"],
            stno_rank=cfg["stno_rank"], cs_mha_layers=tuple(cfg["cs_mha_layers"]), left_ctx=cfg["left_ctx"],
            pos_mode=cfg["pos_mode"]).to(device=DEVICE, dtype=dtype).eval()
        fddt.load_fddt_adapter_weights(self.encoder, model_dir / "fddt_modules.safetensors", device=DEVICE, dtype=dtype)
        self.tok = self.processor.tokenizer

    def mels(self, wav):
        got = self.processor.feature_extractor([wav], sampling_rate=SR, return_tensors="pt", padding=True, truncation=False,
                                               return_attention_mask=True)
        feats, mask = got["input_features"], got["attention_mask"]
        if rem := feats.shape[-1] % 48:
            floor = feats.amin(dim=(-2, -1), keepdim=True)
            feats = torch.cat([feats, floor.expand(1, feats.shape[1], 48 - rem)], dim=-1)
            mask = F.pad(mask, (0, 48 - rem), value=0)
        return feats, mask

    @staticmethod
    def active(p):
        """app.py's choice of the window's voices."""
        cols = [c for c in range(p.shape[1]) if (p[:, c] > 0.35).sum() >= 5 and p[:, c].max() >= 0.45]
        return cols or [c for c in range(p.shape[1]) if (p[:, c] > 0.30).mean() >= 0.02]

    def encode(self, wav, probs):
        feats, mask = self.mels(wav)
        p = torch.from_numpy(probs).float().unsqueeze(0).repeat_interleave(8, dim=1)
        p = F.pad(p, (0, 0, 0, max(0, feats.shape[-1] - p.shape[1])))[:, : feats.shape[-1]]
        stno = self.fddt.compute_stno_probabilities(self.fddt.pool_diarization_to_encoder(p, mask.sum(-1).long()))
        emb, _ = self.encoder.encode_batch(feats.to(DEVICE, self.dtype), mask.to(DEVICE), stno=stno.to(DEVICE))
        return emb[0]

    def decode(self, wav, probs, mode="verbatim", language="French", repeats=3):
        """app.py's _decode_window: one greedy decode per voice, all in one batch. Token ids per voice."""
        ids = lambda s: self.tok.encode(s, add_special_tokens=False)
        special = self.tok.convert_tokens_to_ids
        audio, k = self.encode(wav, probs), probs.shape[1]
        embed = self.model.model.language_model.embed_tokens
        before = ids(f"<|im_start|>system\nmode={mode}<|im_end|>\n<|im_start|>user\n") + [special("<|audio_start|>")]
        after = [special("<|audio_end|>")] + ids("<|im_end|>\n<|im_start|>assistant\n" + (f"language {language}<asr_text>" if language != "Auto" else ""))
        e = lambda t: embed(torch.tensor([t], device=DEVICE)).expand(k, -1, -1)
        lm = self.model.model.language_model
        out = lm(inputs_embeds=torch.cat([e(before), audio, e(after)], dim=1), use_cache=True)
        eos, texts, done, loops = special("<|im_end|>"), [[] for _ in range(k)], [False] * k, 0
        most = [min(384, max(32, round(float((probs[:, i] > 0.25).sum()) * 0.08 * 16) + 28)) for i in range(k)]
        for _ in range(max(most)):
            nxt = self.model.lm_head(out.last_hidden_state[:, -1]).argmax(-1).tolist()
            for i, t in enumerate(nxt):
                if done[i]:
                    continue
                if t == eos:
                    done[i] = True
                    continue
                texts[i].append(t)
                looped, texts[i] = self.fddt.detect_and_trim_rep_loop(texts[i], min_repeats=repeats)
                loops += looped
                done[i] = looped or len(texts[i]) >= most[i]
            if all(done):
                break
            out = lm(inputs_embeds=embed(torch.tensor(nxt, device=DEVICE)[:, None]), past_key_values=out.past_key_values, use_cache=True)
        return texts, loops

    def text(self, ids):
        raw = self.tok.decode(ids, skip_special_tokens=True)
        return raw.split("<asr_text>", 1)[-1].strip()


def text(args):
    trelis = Trelis(args.model, args.space)
    out = Path(args.out) / (f"trelis-{args.policy}-{args.voices}" + ("" if args.tag is None else f"-{args.tag}"))
    out.mkdir(parents=True, exist_ok=True)
    for m in args.meetings:
        if (out / f"{m}.json").exists():
            continue
        wav = pcm(args.corpus, m)
        probs = np.load(Path(args.out) / f"probs-{args.voices}" / f"{m}.npy")
        if args.seconds:
            wav, probs = wav[: args.seconds * SR], probs[: int(args.seconds * 12.5)]
        if args.policy == "published":
            spans = [(a, b, None) for a, b in trelis.fddt.snap_window_cuts(len(wav), probs)]
        else:
            spans = live_cuts(len(wav), probs, *map(float, args.policy.split("-")))
        words, waits, loops, t0 = [], [], 0, time.time()
        with torch.inference_mode():
            for i, (a, b, heard) in enumerate(spans):
                p = probs[a // FRAME : max(a // FRAME + 1, round(b / FRAME))]
                cols = trelis.active(p) if len(p) else []
                if not cols:
                    continue
                p = p[:, cols]
                got, looped = trelis.decode(wav[a:b], p, args.style, args.language, args.repeats)
                loops += looped
                for i_voice, (c, ids) in enumerate(zip(cols, got)):
                    ws = trelis.fddt.align_words_to_active_frames(trelis.text(ids), p[:, i_voice], a / SR, b / SR, str(c))
                    words += ws
                    if heard is not None:
                        waits += [heard / SR - w["end"] for w in ws]
                if i % 20 == 0:
                    print(f"  {m} {i}/{len(spans)} {time.time() - t0:.0f} s", flush=True)
        took = time.time() - t0
        (out / f"{m}.json").write_text(json.dumps({
            "segments": trelis.fddt.group_words_into_turns(words), "words": words, "windows": len(spans), "loops": loops,
            "wall_s": took, "audio_s": len(wav) / SR}, ensure_ascii=False))
        wait = f", sound waited after a word: median {np.median(waits):.1f} s, p90 {np.quantile(waits, 0.9):.1f} s" if waits else ""
        print(f"{m}: {len(spans)} windows, {loops} loops, {took:.0f} s for {len(wav) / SR:.0f} s{wait}", flush=True)


if __name__ == "__main__":
    top = argparse.ArgumentParser()
    sub = top.add_subparsers(required=True)
    v = sub.add_parser("voices")
    for name in ("model", "corpus", "out", "mode"):
        v.add_argument(name)
    v.set_defaults(run=voices)
    t = sub.add_parser("text")
    for name in ("model", "space", "corpus", "out", "policy", "voices"):
        t.add_argument(name)
    t.add_argument("--language", default="French")
    t.add_argument("--style", default="verbatim")
    t.add_argument("--repeats", type=int, default=3, help="repeats of a phrase that end a voice's window; app.py's 3")
    t.add_argument("--seconds", type=int)
    t.add_argument("--tag")
    t.set_defaults(run=text)
    for p in (v, t):
        p.add_argument("meetings", nargs="+")
    args = top.parse_args()
    args.run(args)
