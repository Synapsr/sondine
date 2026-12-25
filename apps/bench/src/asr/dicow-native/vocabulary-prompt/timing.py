"""timing.py OUT_DIR [--score] : the cost runs on the same requests, no list and the lists of 20, 50 and 100 taking turns
(the machine is shared): 2 SUMM-RE slices and 20 VoxPopuli cuts of the second half, two rounds.
With --score: the time of each size against no list, both rounds together, and the peak memory."""
import json, sys, subprocess
from pathlib import Path
N = Path("/Volumes/T7/Mac-dev/tmp/dicow-names"); V = Path("/Volumes/T7/Mac-dev/tmp/dicow-vocab")
M = "/Volumes/T7/Mac-dev/tmp/dicow-mac-bench/models/ggml/ggml-dicow-v3.3-large-q8_0.bin"
out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
lists = json.load(open(V / "lists.json"))["requests"]
reqs = [r for r in json.load(open(N / "data/requests.json")) if r["half"] == 1]
pick = [r for r in reqs if r["corpus"] == "summre"][:2] + sorted((r for r in reqs if r["corpus"] == "vox"), key=lambda r: r["id"])[:20]
SIZES = ("none", "20", "50", "100")
def jobs(size):
    p = out / f"jobs-{size}.jsonl"
    with open(p, "w") as f:
        for r in pick:
            j = {"id": r["id"], "pcm": r["pcm"] if r["pcm"].startswith("/") else f"{N}/{r['pcm']}", "turns": r["turns"]}
            if "start" in r: j["start"] = r["start"]; j["end"] = r["end"]
            if size != "none": j["words"] = lists[r["id"]]["lists"][size]
            f.write(json.dumps(j, ensure_ascii=False) + "\n")
    return p
if "--score" in sys.argv:
    t = {}
    for rnd in (1, 2):
        for size in SIZES:
            for e in map(json.loads, open(out / f"r{rnd}-{size}.jsonl")):
                if e.get("type") == "end": k = (size, e["id"].split(":")[0]); t[k] = t.get(k, 0) + e["wall_s"]
            peak = json.load(open(out / f"r{rnd}-{size}.jsonl.meta.json"))["peak_bytes"] / 1e6
            print(f"round {rnd}, list {size}: peak {peak:.0f} MB")
    for size in SIZES[1:]:
        for c in ("summre", "vox"): print(f"list {size}, {c}: {100 * (t[(size, c)] / t[('none', c)] - 1):+.1f} % time")
    sys.exit()
for rnd in (1, 2):
    for size in SIZES:
        subprocess.run([str(N / "venv/bin/python"), str(V / "scripts/batch.py"), str(V / (sys.argv[2] if len(sys.argv) > 2 and not sys.argv[2].startswith("--") else "bin-new") / "worker"), M, str(jobs(size)), str(out / f"r{rnd}-{size}.jsonl")], check=True)
