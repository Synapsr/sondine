"""jobs.py OUT.jsonl LIST|none CORPORA HALF : the requests as batch.py jobs, with their list (lists.json) or none."""
import json, sys
import os
ROOT = os.environ["DICOW_BENCH_ROOT"]
N = f"{ROOT}/dicow-names"; V = f"{ROOT}/dicow-vocab"
out, key, corpora, half = sys.argv[1], sys.argv[2], sys.argv[3].split(","), sys.argv[4]
reqs = json.load(open(f"{N}/data/requests.json")); lists = json.load(open(f"{V}/lists.json"))["requests"]
sel = [r for r in reqs if r["corpus"] in corpora and (half == "all" or r["half"] == int(half))]
sel.sort(key=lambda r: ({"summre": 0, "vox": 1, "trace": 2, "voxen": 3}[r["corpus"]], r["id"]))
with open(out, "w") as f:
    for r in sel:
        j = {"id": r["id"], "pcm": r["pcm"] if r["pcm"].startswith("/") else f"{N}/{r['pcm']}", "turns": r["turns"]}
        if "start" in r: j["start"] = r["start"]; j["end"] = r["end"]
        if key != "none": j["words"] = lists[r["id"]]["lists"][key]
        f.write(json.dumps(j, ensure_ascii=False) + "\n")
print(len(sel), "jobs", out)
