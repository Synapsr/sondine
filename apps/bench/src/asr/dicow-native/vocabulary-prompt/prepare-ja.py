"""prepare-ja.py : FLEURS ja_jp test's first 120 utterances as PCM, and their jobs without words and with 20 words."""
import tarfile, csv, json, io, sys
import numpy as np, soundfile as sf
import os
ROOT = os.environ["DICOW_BENCH_ROOT"]
D = f"{ROOT}/dicow-readable/data/fleurs/ja_jp"; V = f"{ROOT}/dicow-vocab"
rows = list(csv.reader(open(f"{D}/test.tsv"), delimiter="\t"))
want = {}
for r in rows:
    if r[1] not in want and len(want) < 120: want[r[1]] = r[2]
words = json.load(open(f"{V}/lists.json"))["fixed"]["en"][:20]
jobs = {}
with tarfile.open(f"{D}/test.tar.gz") as t:
    for m in t:
        name = m.name.rsplit("/", 1)[-1]
        if name not in want or not m.isfile(): continue
        x, rate = sf.read(io.BytesIO(t.extractfile(m).read()), dtype="float32")
        assert rate == 16000 and x.ndim == 1
        pcm = (np.clip(x, -1, 1) * 32767).astype("<i2").tobytes()
        p = f"{D}/pcm/{name[:-4]}.pcm"; open(p, "wb").write(pcm)
        dur = len(pcm) / 32000
        jobs[name] = {"id": "ja:" + name[:-4], "pcm": p, "turns": [[0, 0.0, round(dur, 3)]], "ref": want[name]}
json.dump({j["id"]: j["ref"] for j in jobs.values()}, open(f"{V}/jobs/ja-refs.json", "w"), ensure_ascii=False)
for key in ("none", "20"):
    with open(f"{V}/jobs/ja-{key}.jsonl", "w") as f:
        for j in jobs.values():
            o = {k: v for k, v in j.items() if k != "ref"}
            if key == "20": o["words"] = words
            f.write(json.dumps(o, ensure_ascii=False) + "\n")
print(len(jobs), "utterances", sum(j["turns"][0][2] for j in jobs.values()) / 60, "min; words", words)
