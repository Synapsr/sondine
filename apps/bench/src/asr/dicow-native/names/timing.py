"""timing.py OUT_DIR [--score] : the cost runs, on the same requests, today and B taking turns (the machine is shared):
2 SUMM-RE slices and 20 VoxPopuli cuts of the second half, lists of 20, 100 and 500, two rounds.
With --score: the time of each size against no list, both rounds together, and the peak memory."""
import json, sys, subprocess
from pathlib import Path
W = Path("/Volumes/T7/Mac-dev/tmp/dicow-names"); M = "/Volumes/T7/Mac-dev/tmp/dicow-mac-bench/models/ggml/ggml-dicow-v3.3-large-q8_0.bin"
out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
reqs = [r for r in json.load(open(W / "data/requests.json")) if r["half"] == 1]
pick = [r for r in reqs if r["corpus"] == "summre"][:2] + sorted((r for r in reqs if r["corpus"] == "vox"), key=lambda r: r["id"])[:20]
def jobs(size):
    p = out / f"jobs-{size}.jsonl"
    with open(p, "w") as f:
        for r in pick:
            j = {"id": r["id"], "pcm": r["pcm"], "turns": r["turns"]}
            if "start" in r: j["start"] = r["start"]; j["end"] = r["end"]
            if size != "none": j["words"] = [w[0].upper() + w[1:] for w in r["lists"][size]]
            f.write(json.dumps(j, ensure_ascii=False) + "\n")
    return p
if "--score" in sys.argv:
    t = {}
    for rnd in (1, 2):
        for size in ("none", "20", "100", "500"):
            for e in map(json.loads, open(out / f"r{rnd}-{size}.jsonl")):
                if e.get("type") == "end": k = (size, e["id"].split(":")[0]); t[k] = t.get(k, 0) + e["wall_s"]
            peak = json.load(open(out / f"r{rnd}-{size}.jsonl.meta.json"))["peak_bytes"] / 1e6
            print(f"round {rnd}, list {size}: peak {peak:.0f} MB")
    for size in ("20", "100", "500"):
        for c in ("summre", "vox"): print(f"list {size}, {c}: {100 * (t[(size, c)] / t[('none', c)] - 1):+.1f} % time")
    sys.exit()
for rnd in (1, 2):
    for size in ("none", "20", "100", "500"):
        args = [] if size == "none" else ["--words", "boost", "--words-strength", "3", "--words-first", "1"]
        subprocess.run([str(W / "venv/bin/python"), str(W / "scripts/batch.py"), str(W / "bin-study2/worker"), M, str(jobs(size)), str(out / f"r{rnd}-{size}.jsonl"), *args], check=True)
