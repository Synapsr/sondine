#!/usr/bin/env python3
"""Sequential benchmark harness for native DiCoW (whisper.cpp Metal).

For each SUMM-RE meeting:
  1. Runs `speech diarize` (Nemotron-3-Diarization 99M Q8_0) under `/usr/bin/time -l`
     and waits for it to exit completely (zero RAM overlap with DiCoW, matching light.ts).
  2. Runs `sondine-dicow-cli` under `/usr/bin/time -l` (measuring peak footprint & wall time).
  3. Scores all runs with exact Sondine `fr-norm/1` + MeetEval 0.4.3 (`tcpWER` seg & word,
     `cpWER`, speaker-agnostic `WER`) and the 2026-11-09 word-timing metrics.
"""
from __future__ import annotations

import argparse
import json
import os
import statistics
import struct
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

import kaldialign
import meeteval

SAMPLE_RATE = 16_000
REPO_ROOT = Path(__file__).resolve().parents[5]


def wave_bytes(pcm16_bytes: bytes, sr: int = SAMPLE_RATE) -> bytes:
    n = len(pcm16_bytes)
    hdr = struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF", 36 + n, b"WAVE", b"fmt ", 16, 1, 1, sr, sr * 2, 2, 16, b"data", n,
    )
    return hdr + pcm16_bytes


def parse_time_l(stderr_text: str) -> dict[str, Any]:
    info: dict[str, Any] = {}
    for line in stderr_text.splitlines():
        s = line.strip()
        if "peak memory footprint" in s:
            info["peak_footprint_bytes"] = int(s.split()[0])
        elif "maximum resident set size" in s:
            info["max_rss_bytes"] = int(s.split()[0])
        elif " real " in f" {s} " and " user " in s and " sys" in s:
            parts = s.split()
            info["real_s"] = float(parts[0])
    return info


def sys_snapshot() -> dict[str, Any]:
    up = subprocess.run(["uptime"], capture_output=True, text=True).stdout.strip()
    sw = subprocess.run(["sysctl", "-n", "vm.swapusage"], capture_output=True, text=True).stdout.strip()
    pr = subprocess.run(["sysctl", "-n", "kern.memorystatus_vm_pressure_level"], capture_output=True, text=True).stdout.strip()
    vm = subprocess.run(["vm_stat"], capture_output=True, text=True).stdout
    ps = 16384
    free = inact = spec = 0
    for ln in vm.splitlines():
        if "page size of" in ln:
            ps = int(ln.split("page size of")[1].split("bytes")[0].strip())
        elif ln.startswith("Pages free:"):
            free = int(ln.split(":")[1].strip().rstrip("."))
        elif ln.startswith("Pages inactive:"):
            inact = int(ln.split(":")[1].strip().rstrip("."))
        elif ln.startswith("Pages speculative:"):
            spec = int(ln.split(":")[1].strip().rstrip("."))
    avail_gb = round((free + inact + spec) * ps / 1e9, 2)
    return {"uptime": up, "avail_gb": avail_gb, "swap": sw, "pressure": pr}


def fr_norm_batch(texts: list[str], node_bin: str) -> list[list[str]]:
    js = f"""
import {{ readFileSync }} from "node:fs";
import {{ allowExtensionlessTs }} from {json.dumps(str(REPO_ROOT / "apps/bench/src/ts-resolve.ts"))};
allowExtensionlessTs();
const {{ frNormTokens }} = await import({json.dumps(str(REPO_ROOT / "packages/core/src/text/fr-norm.ts"))});
const input = JSON.parse(readFileSync(0, "utf8"));
const out = input.map((text) =>
  frNormTokens(text.replaceAll("_", " "), {{ language: "fr" }}).flatMap((t) =>
    t.split(/['’]/u).filter((p) => p !== ""),
  ),
);
process.stdout.write(JSON.stringify(out));
"""
    proc = subprocess.run(
        [node_bin, "--input-type=module", "-e", js],
        input=json.dumps(texts, ensure_ascii=False).encode("utf-8"),
        capture_output=True,
        check=True,
    )
    return json.loads(proc.stdout.decode("utf-8"))


def expand_words(items: list[tuple[float, float, str, str]], node_bin: str) -> list[tuple[float, float, str, str]]:
    normed = fr_norm_batch([it[3] for it in items], node_bin)
    out: list[tuple[float, float, str, str]] = []
    for (st, en, spk, _raw), toks in zip(items, normed):
        if not toks:
            continue
        span = max(0.0, en - st)
        n = len(toks)
        for i, tok in enumerate(toks):
            ws = st + span * (i / n)
            we = st + span * ((i + 1) / n)
            out.append((ws, max(we, ws + 0.01), spk, tok))
    return out


def compute_wer_stats(ref_words: list[str], hyp_words: list[str]) -> dict[str, Any]:
    eps = "<eps>"
    ali = kaldialign.align(ref_words, hyp_words, eps)
    ins = dele = sub = 0
    for r, h in ali:
        if r == eps:
            ins += 1
        elif h == eps:
            dele += 1
        elif r != h:
            sub += 1
    errs = ins + dele + sub
    n = len(ref_words)
    return {"errors": errs, "length": n, "rate": errs / n if n else 0.0, "del": dele}


def score_run(corpus_dir: Path, out_dir: Path, meetings: list[str], node_bin: str) -> dict[str, Any]:
    ref_seglst: list[dict[str, Any]] = []
    hyp_seg_seglst: list[dict[str, Any]] = []
    hyp_word_seglst: list[dict[str, Any]] = []
    hyp_word_mid_seglst: list[dict[str, Any]] = []

    per_meeting: dict[str, Any] = {}
    all_loop_events: list[dict[str, Any]] = []
    tot_wer_err = tot_wer_len = tot_wer_del = 0
    all_mid: list[float] = []
    all_signed: list[float] = []
    all_mid_v2: list[float] = []
    all_signed_v2: list[float] = []
    tot_audio_s = tot_seg_dur = tot_ref_seg_dur = 0.0
    tot_segs = spread_segs = 0

    for m in meetings:
        ref = json.loads((corpus_dir / m / "reference.json").read_text())
        hyp = json.loads((out_dir / f"{m}.json").read_text())
        dur_s = ref["durationMs"] / 1000.0
        tot_audio_s += dur_s

        ref_normed = fr_norm_batch([s["text"] for s in ref["segments"]], node_bin)
        for s, toks in zip(ref["segments"], ref_normed):
            tot_ref_seg_dur += max(0.0, float(s["end"]) - float(s["start"]))
            if toks:
                ref_seglst.append({
                    "session_id": m,
                    "speaker": str(s["speaker"]),
                    "start_time": float(s["start"]),
                    "end_time": max(float(s["end"]), float(s["start"]) + 0.01),
                    "words": " ".join(toks),
                })

        hyp_segs = hyp["segments"]
        hyp_normed = fr_norm_batch([s["text"] for s in hyp_segs], node_bin)
        m_seg_dur = 0.0
        m_spread = 0
        for s, toks in zip(hyp_segs, hyp_normed):
            seg_d = max(0.0, float(s["end"]) - float(s["start"]))
            m_seg_dur += seg_d
            if seg_d > 2.0 + 1.0 * max(1, len(s["text"].split())):
                m_spread += 1
            if toks:
                hyp_seg_seglst.append({
                    "session_id": m,
                    "speaker": f"S{s['speaker']}",
                    "start_time": float(s["start"]),
                    "end_time": max(float(s["end"]), float(s["start"]) + 0.01),
                    "words": " ".join(toks),
                })
        tot_seg_dur += m_seg_dur
        tot_segs += len(hyp_segs)
        spread_segs += m_spread

        ref_word_items = sorted(
            [(float(w[0]), float(w[1]), str(s["speaker"]), str(w[2])) for s in ref["segments"] for w in s.get("words", [])],
            key=lambda x: (x[0], x[1]),
        )
        ref_tw = expand_words(ref_word_items, node_bin)
        def align_word_times(tok_list: list[dict[str, Any]], seglst_out: list[dict[str, Any]], mid_out: list[float], signed_out: list[float]) -> list[float]:
            hyp_word_items = [(float(t["start"]), float(t["end"]), f"S{t['speaker']}", str(t["text"])) for t in tok_list]
            hyp_tw = expand_words(hyp_word_items, node_bin)
            for ws, we, spk, tok in hyp_tw:
                seglst_out.append({"session_id": m, "speaker": spk, "start_time": ws, "end_time": we, "words": tok})
            ali = kaldialign.align([w[3] for w in ref_tw], [w[3] for w in hyp_tw], "<eps>")
            ri = hi = 0
            diffs: list[float] = []
            for r_tok, h_tok in ali:
                if r_tok != "<eps>" and h_tok != "<eps>":
                    if r_tok == h_tok:
                        sm = 0.5 * (hyp_tw[hi][0] + hyp_tw[hi][1]) - 0.5 * (ref_tw[ri][0] + ref_tw[ri][1])
                        signed_out.append(sm)
                        d = abs(sm)
                        diffs.append(d)
                        mid_out.append(d)
                    ri += 1
                    hi += 1
                elif r_tok != "<eps>":
                    ri += 1
                else:
                    hi += 1
            return diffs

        m_diffs = align_word_times(hyp.get("tokens", []), hyp_word_seglst, all_mid, all_signed)
        m_diffs_v2 = align_word_times(hyp.get("tokens_midpoint", hyp.get("tokens", [])), hyp_word_mid_seglst, all_mid_v2, all_signed_v2)

        m_loop_events = hyp.get("loop_guard_events", [])
        all_loop_events.extend(m_loop_events)

        ref_sorted = sorted(ref["segments"], key=lambda s: s["start"])
        hyp_sorted = sorted(hyp_segs, key=lambda s: s["start"])
        w_ref = [t for lst in fr_norm_batch([s["text"] for s in ref_sorted], node_bin) for t in lst]
        w_hyp = [t for lst in fr_norm_batch([s["text"] for s in hyp_sorted], node_bin) for t in lst]
        wer = compute_wer_stats(w_ref, w_hyp)
        tot_wer_err += wer["errors"]
        tot_wer_len += wer["length"]
        tot_wer_del += wer["del"]

        per_meeting[m] = {
            "duration_s": round(dur_s, 1),
            "ref_speakers": len({s["speaker"] for s in ref["segments"]}),
            "hyp_speakers": len({s["speaker"] for s in hyp_segs}),
            "wer": round(wer["rate"] * 100, 2),
            "del_pct": round(wer["del"] / wer["length"] * 100, 2) if wer["length"] else 0.0,
            "matched_words": len(m_diffs),
            "median_word_err_s": round(statistics.median(m_diffs), 3) if m_diffs else None,
            "median_word_err_mid_s": round(statistics.median(m_diffs_v2), 3) if m_diffs_v2 else None,
            "gt2s_pct": round(100.0 * sum(1 for d in m_diffs if d > 2.0) / len(m_diffs), 2) if m_diffs else None,
            "gt5s_pct": round(100.0 * sum(1 for d in m_diffs if d > 5.0) / len(m_diffs), 2) if m_diffs else None,
            "loop_guard_triggers": len(m_loop_events),
            "diar_s": hyp.get("diar_s"),
            "load_s": hyp.get("load_s"),
            "asr_s": hyp.get("asr_s"),
            "total_s": hyp.get("total_s"),
            "rtfx_total": hyp.get("rtfx_total"),
            "diar_peak_gb": hyp.get("diar_peak_gb"),
            "asr_peak_gb": hyp.get("asr_peak_gb"),
            "windows_skipped": hyp.get("windows_skipped"),
            "windows_total": hyp.get("windows_total"),
        }

    ref_obj = meeteval.io.SegLST(ref_seglst)
    hyp_seg_obj = meeteval.io.SegLST(hyp_seg_seglst)
    hyp_word_obj = meeteval.io.SegLST(hyp_word_seglst)
    hyp_word_mid_obj = meeteval.io.SegLST(hyp_word_mid_seglst)

    tcp_seg = meeteval.wer.tcpwer(ref_obj, hyp_seg_obj, collar=5)
    cp_seg = meeteval.wer.cpwer(ref_obj, hyp_seg_obj)
    tcp_word = meeteval.wer.tcpwer(ref_obj, hyp_word_obj, collar=5)
    tcp_word_mid = meeteval.wer.tcpwer(ref_obj, hyp_word_mid_obj, collar=5)

    tcp_seg_avg = meeteval.wer.combine_error_rates(tcp_seg)
    cp_seg_avg = meeteval.wer.combine_error_rates(cp_seg)
    tcp_word_avg = meeteval.wer.combine_error_rates(tcp_word)
    tcp_word_mid_avg = meeteval.wer.combine_error_rates(tcp_word_mid)

    for m in meetings:
        per_meeting[m]["tcpwer_seg"] = round(tcp_seg[m].error_rate * 100, 2)
        per_meeting[m]["cpwer"] = round(cp_seg[m].error_rate * 100, 2)
        per_meeting[m]["tcpwer_word"] = round(tcp_word[m].error_rate * 100, 2)
        per_meeting[m]["tcpwer_word_midpoint"] = round(tcp_word_mid[m].error_rate * 100, 2)

    def summarize_wt(mids: list[float], signeds: list[float]) -> dict[str, Any]:
        s_mids = sorted(mids)
        n = len(s_mids)
        return {
            "matched_words": n,
            "median_mid_err_s": round(s_mids[n // 2], 3) if n else None,
            "p90_mid_err_s": round(s_mids[int(0.9 * n)], 3) if n else None,
            "p95_mid_err_s": round(s_mids[int(0.95 * n)], 3) if n else None,
            "bias_median_s": round(statistics.median(signeds), 3) if n else None,
            "gt025s_pct": round(100.0 * sum(1 for d in s_mids if d > 0.25) / n, 1) if n else None,
            "gt05s_pct": round(100.0 * sum(1 for d in s_mids if d > 0.5) / n, 1) if n else None,
            "gt1s_pct": round(100.0 * sum(1 for d in s_mids if d > 1.0) / n, 2) if n else None,
            "gt2s_pct": round(100.0 * sum(1 for d in s_mids if d > 2.0) / n, 2) if n else None,
            "gt5s_pct": round(100.0 * sum(1 for d in s_mids if d > 5.0) / n, 2) if n else None,
            "gt30s_pct": round(100.0 * sum(1 for d in s_mids if d > 30.0) / n, 2) if n else None,
            "segments_over_audio": round(tot_seg_dur / tot_audio_s, 3) if tot_audio_s else None,
            "ref_segments_over_audio": round(tot_ref_seg_dur / tot_audio_s, 3) if tot_audio_s else None,
            "spread_segments": f"{spread_segs} of {tot_segs}",
        }

    return {
        "meetings_count": len(meetings),
        "meetings": meetings,
        "totals": {
            "ref_words": tcp_seg_avg.length,
            "wer": round(100.0 * tot_wer_err / tot_wer_len, 2) if tot_wer_len else None,
            "del_pct": round(100.0 * tot_wer_del / tot_wer_len, 2) if tot_wer_len else None,
            "cpwer": round(cp_seg_avg.error_rate * 100, 2),
            "tcpwer_seg": round(tcp_seg_avg.error_rate * 100, 2),
            "tcpwer_word": round(tcp_word_avg.error_rate * 100, 2),
            "tcpwer_word_midpoint": round(tcp_word_mid_avg.error_rate * 100, 2),
            "speakers_exact": f"{sum(1 for m in meetings if per_meeting[m]['hyp_speakers'] == per_meeting[m]['ref_speakers'])}/{len(meetings)}",
        },
        "word_times": summarize_wt(all_mid, all_signed),
        "word_times_midpoint": summarize_wt(all_mid_v2, all_signed_v2),
        "loop_guard": {
            "total_triggers": len(all_loop_events),
            "events": all_loop_events,
        },
        "per_meeting": per_meeting,
    }


def main() -> None:
    ap = argparse.ArgumentParser(description="Run sequential speech diarize -> native DiCoW bench on SUMM-RE")
    ap.add_argument("--dicow-bin", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--speech", required=True)
    ap.add_argument("--diarizer", required=True)
    ap.add_argument("--corpus", required=True)
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--meetings", nargs="*", default=None)
    ap.add_argument("--threads", type=int, default=4)
    ap.add_argument("--node", default="/opt/homebrew/bin/node")
    ap.add_argument("--language", default=None)
    ap.add_argument("--no-dtw", action="store_true")
    args = ap.parse_args()

    corpus_dir = Path(args.corpus)
    out_dir = Path(args.out_dir)
    diar_dir = out_dir / "diar"
    out_dir.mkdir(parents=True, exist_ok=True)
    diar_dir.mkdir(parents=True, exist_ok=True)

    all_meetings = sorted(p.name for p in corpus_dir.iterdir() if (p / "reference.json").exists())
    chosen = args.meetings if args.meetings else all_meetings

    snap_before = sys_snapshot()
    print(f"[SYS BEFORE] {json.dumps(snap_before)}", flush=True)

    tot_audio = tot_diar = tot_asr = tot_load = 0.0
    max_diar_fp = max_asr_fp = max_asr_rss = 0
    tot_win = tot_skip = 0

    for m in chosen:
        ref = json.loads((corpus_dir / m / "reference.json").read_text())
        pcm_path = corpus_dir / m / ref["mix"]["pcm"]
        audio_s = ref["durationMs"] / 1000.0
        wav = wave_bytes(pcm_path.read_bytes())

        # Step 1: `speech diarize` runs and EXITS completely before DiCoW starts
        t0 = time.perf_counter()
        dproc = subprocess.run(
            ["/usr/bin/time", "-l", args.speech, "diarize", args.diarizer, "--format", "json", "--device", "gpu", "--threads", str(args.threads), "/dev/stdin"],
            input=wav,
            capture_output=True,
            check=True,
        )
        diar_s = time.perf_counter() - t0
        diar_tl = parse_time_l(dproc.stderr.decode("utf-8", errors="replace"))
        diar_fp = diar_tl.get("peak_footprint_bytes", 0)
        max_diar_fp = max(max_diar_fp, diar_fp)

        dlines = [ln for ln in dproc.stdout.decode("utf-8", errors="replace").splitlines() if ln.strip()]
        diar_json_path = diar_dir / f"{m}.json"
        diar_json_path.write_text(dlines[-1] + "\n")

        # Step 2: Native DiCoW (`sondine-dicow-cli`) runs sequentially under `/usr/bin/time -l`
        out_json_path = out_dir / f"{m}.json"
        cmd = [
            "/usr/bin/time", "-l", args.dicow_bin,
            "--model", args.model,
            "--pcm", str(pcm_path),
            "--diar-json", str(diar_json_path),
            "--out", str(out_json_path),
            "--meeting", m,
            "--threads", str(args.threads),
        ]
        if args.language:
            cmd.extend(["--language", args.language])
        if args.no_dtw:
            cmd.append("--no-dtw")

        t1 = time.perf_counter()
        aproc = subprocess.run(cmd, capture_output=True, text=True, check=True)
        asr_wall_s = time.perf_counter() - t1
        for line in aproc.stderr.splitlines():
            if "[LOOP-GUARD]" in line:
                print(line, flush=True)
        asr_tl = parse_time_l(aproc.stderr)
        asr_fp = asr_tl.get("peak_footprint_bytes", 0)
        asr_rss = asr_tl.get("max_rss_bytes", 0)
        max_asr_fp = max(max_asr_fp, asr_fp)
        max_asr_rss = max(max_asr_rss, asr_rss)

        payload = json.loads(out_json_path.read_text())
        payload["diar_s"] = round(diar_s, 3)
        payload["asr_wall_s"] = round(asr_wall_s, 3)
        payload["total_s"] = round(diar_s + asr_wall_s, 3)
        payload["rtfx_total"] = round(audio_s / (diar_s + asr_wall_s), 3)
        payload["diar_peak_gb"] = round(diar_fp / 1e9, 3)
        payload["asr_peak_gb"] = round(asr_fp / 1e9, 3)
        payload["asr_rss_gb"] = round(asr_rss / 1e9, 3)
        out_json_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n")

        tot_audio += audio_s
        tot_diar += diar_s
        tot_asr += asr_wall_s
        tot_load += float(payload.get("load_s", 0.0))
        tot_win += int(payload.get("windows_total", 0))
        tot_skip += int(payload.get("windows_skipped", 0))

        print(
            f"[RUN] {m}: dur={audio_s:.1f}s diar={diar_s:.1f}s ({diar_fp/1e9:.2f}GB) "
            f"dicow={asr_wall_s:.1f}s (load={payload['load_s']:.2f}s, {asr_fp/1e9:.2f}GB fp / {asr_rss/1e9:.2f}GB rss) "
            f"tot={diar_s+asr_wall_s:.1f}s rtfx={audio_s/(diar_s+asr_wall_s):.2f}x "
            f"spk={payload['n_spk']} lang={payload['language']} skip={payload['windows_skipped']}/{payload['windows_total']}",
            flush=True,
        )

    snap_after = sys_snapshot()
    print(f"[SYS AFTER] {json.dumps(snap_after)}", flush=True)

    scores = score_run(corpus_dir, out_dir, chosen, args.node)
    scores["timing_and_memory"] = {
        "model": Path(args.model).name,
        "total_audio_s": round(tot_audio, 1),
        "total_diar_s": round(tot_diar, 2),
        "total_asr_wall_s": round(tot_asr, 2),
        "total_load_s": round(tot_load, 2),
        "total_wall_s": round(tot_diar + tot_asr, 2),
        "rtfx_diar": round(tot_audio / tot_diar, 2) if tot_diar else 0.0,
        "rtfx_asr_only": round(tot_audio / tot_asr, 2) if tot_asr else 0.0,
        "rtfx_total": round(tot_audio / (tot_diar + tot_asr), 2) if (tot_diar + tot_asr) else 0.0,
        "peak_diar_footprint_gb": round(max_diar_fp / 1e9, 3),
        "peak_asr_footprint_gb": round(max_asr_fp / 1e9, 3),
        "peak_asr_rss_gb": round(max_asr_rss / 1e9, 3),
        "windows_total": tot_win,
        "windows_skipped": tot_skip,
        "sys_before": snap_before,
        "sys_after": snap_after,
    }
    summary_path = out_dir / "score_summary.json"
    summary_path.write_text(json.dumps(scores, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(scores, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
