"""whole.py RUN... : the whole meetings (runs/RUN-{none,a,b}.jsonl): per meeting and list, the words, the listed words
written (none is said: every one is invented), the guards' counts, the time against no words, and the loss: stretches of
2 s or more that the run without words covers with lines and the run with words covers with none (uncovered.py)."""
import json, os, re, sys, importlib.util
ROOT = os.environ["DICOW_BENCH_ROOT"]; V = f"{ROOT}/dicow-vocab"
spec = importlib.util.spec_from_file_location("uncovered", f"{V}/scripts/uncovered.py"); u = importlib.util.module_from_spec(spec)
argv = sys.argv; sys.argv = ["uncovered"]; spec.loader.exec_module(u); sys.argv = argv
jobs = {k: {j["id"]: j for j in map(json.loads, open(f"{V}/jobs/whole-{k}.jsonl"))} for k in ("a", "b")}
base = u.ld(sys.argv[1] + "-none")
words = lambda e: len(e.get("text", "").split())
for run in sys.argv[1:]:
    for k in ("a", "b"):
        if not os.path.exists(f"{V}/runs/{run}-{k}.jsonl"): continue
        r = u.ld(f"{run}-{k}"); tot = {"words": 0, "words_none": 0, "wall": 0, "wall_none": 0, "listed": 0, "lost": [], "guards": {}}
        for i, e in r.items():
            b = base[i]; listed = {w.lower() for w in jobs[k][i]["words"]}
            tot["words"] += words(e); tot["words_none"] += words(b); tot["wall"] += e["wall_s"]; tot["wall_none"] += b["wall_s"]
            tot["listed"] += sum(1 for w in re.findall(r"[\w'-]+", e["text"].lower()) if w in listed)
            tot["lost"] += [(i.split(":")[1],) + x for x in u.loss(b, e)]
            for g, v in e.get("words", {}).items():
                if isinstance(v, int): tot["guards"][g] = tot["guards"].get(g, 0) + v
        lost = tot.pop("lost")
        print(f"{run}-{k}: {len(r)} meetings, words {tot['words']} vs {tot['words_none']}, listed written {tot['listed']}, "
              f"time {100 * (tot['wall'] / tot['wall_none'] - 1):+.1f} %, guards {tot['guards']}")
        print(f"  lost >=2 s: {len(lost)}, >=3 s: {sum(x[1] >= 3 for x in lost)}, words {sum(x[2] for x in lost)}: "
              + ", ".join(f"{m} {d} s {w} w at {s}" for m, d, w, s in sorted(lost, key=lambda x: -x[1])))
