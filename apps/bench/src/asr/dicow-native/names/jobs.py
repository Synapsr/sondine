"""jobs.py OUT.jsonl SIZE|none [corpus,...] [half|all] [limit] : the requests as batch.py jobs, with the list of SIZE (or none)."""
import json, sys
out, size, *rest = sys.argv[1:]
corpora = rest[0].split(",") if rest else ["vox", "summre", "trace"]
half = rest[1] if len(rest) > 1 else "all"; limit = int(rest[2]) if len(rest) > 2 else None
def list_of(r, size):
    """The list of SIZE; with a trailing nt, the same list without its traps (what a user's own list looks like)."""
    if size.endswith("nt"): return [w for w in r["lists"][size[:-2]] if r["roles"][w] != "trap"]
    return r["lists"][size]
reqs = json.load(open("/Volumes/T7/Mac-dev/tmp/dicow-names/data/requests.json"))
sel = [r for r in reqs if r["corpus"] in corpora and (half == "all" or r["half"] == int(half))]
# Long requests first so a resumed batch keeps its order; within a corpus by id.
sel.sort(key=lambda r: ({"summre": 0, "vox": 1, "trace": 2, "voxen": 3}[r["corpus"]], r["id"]))
if limit: sel = sel[:limit]
with open(out, "w") as f:
    for r in sel:
        j = {"id": r["id"], "pcm": r["pcm"], "turns": r["turns"]}
        if "start" in r: j["start"] = r["start"]; j["end"] = r["end"]
        if size != "none": j["words"] = [w[0].upper() + w[1:] for w in list_of(r, size)]  # as a user writes names
        f.write(json.dumps(j, ensure_ascii=False) + "\n")
print(len(sel), "jobs", out)
