"""base-vocabulary.py SIZE: today then sondine-readable then vocabulary/4, as runs/basevocab{SIZE}-{corpus}.jsonl (CPU only)."""
import json, sys, subprocess, re
from pathlib import Path
W = Path("/Volumes/T7/Mac-dev/tmp/dicow-names"); size = sys.argv[1]
RD = [str(W / "swift-build/release/sondine-readable"), "--size", "large", "--model", "/Volumes/T7/Mac-dev/tmp/dicow-readable/rd/large/q8.onnx", "--vocabulary", "/Volumes/T7/Mac-dev/tmp/dicow-readable/rd/large/sp.model"]
reqs = {r["id"]: r for r in json.load(open(W / "data/requests.json"))}
for corpus in ("summre", "vox", "trace"):
    src = W / f"runs/base-{corpus}.jsonl"
    if not src.exists(): continue
    runs = [json.loads(l) for l in open(src)]; lines = []; read = []
    for e in runs:
        if e.get("type") != "end": read.append(e); continue
        segs = [{"speaker": s["speaker"] if s["speaker"] is not None else 0, "start": s["start"], "end": s["end"], "words": s["text"].split()} for s in e["segments"]]
        p = subprocess.run(["nice", "-n", "10", *RD], input=json.dumps({"language": (e.get("languages") or ["fr"])[0], "segments": segs}), capture_output=True, text=True)
        a = json.loads(p.stdout) if p.returncode == 0 else {"checked": False, "segments": segs}
        e = dict(e); e["segments"] = [dict(s, text=" ".join(x["words"])) for s, x in zip(e["segments"], a["segments"])]
        read.append(e)
        names = [w[0].upper() + w[1:] for w in reqs[e["id"]]["lists"][size]]
        lines.append(json.dumps({"id": e["id"], "segments": [{"text": s["text"]} for s in e["segments"]], "names": names}, ensure_ascii=False))
    (W / "tmp/vin.jsonl").write_text("\n".join(lines) + "\n")
    subprocess.run(["node", str(W / "scripts/vocabulary.mts"), str(W / "tmp/vin.jsonl"), str(W / "tmp/vout.jsonl")], check=True)
    fixed = {x["id"]: x for x in map(json.loads, open(W / "tmp/vout.jsonl"))}
    with open(W / f"runs/basevocab{size}-{corpus}.jsonl", "w") as f:
        for e in read:
            if e["id"] in fixed:
                x = fixed[e["id"]]; e["segments"] = [dict(s, text=t["text"]) for s, t in zip(e["segments"], x["segments"])]
                e["text"] = " ".join(s["text"] for s in e["segments"]); e["vocab_replaced"] = x["replaced"]
            f.write(json.dumps(e, ensure_ascii=False) + "\n")
    print(corpus, sum(fixed[i]["replaced"] for i in fixed), "words respelled")
