"""uncovered.py RUN [RUN_WITH_WORDS] : speech no line covers.
Per voice: its turns, merged across gaps of at most G s, minus the extent of its lines; the stretches left, by length,
for G in 0, 0.5, 1. With a second run: the loss, the stretches of 2 s or more that the first run's lines cover (any voice)
and no line of the second covers, with the first run's words whose middle falls inside.
RUN names runs/RUN.jsonl; jobs come from the requests (dicow-names) or jobs/whole-none.jsonl."""
import json, os, sys, collections
ROOT = os.environ["DICOW_BENCH_ROOT"]; V = f"{ROOT}/dicow-vocab"
turns_of = {r["id"]: r["turns"] for r in json.load(open(f"{ROOT}/dicow-names/data/requests.json"))}
for l in open(f"{V}/jobs/whole-none.jsonl"): j = json.loads(l); turns_of[j["id"]] = j["turns"]
ld = lambda n: {e["id"]: e for e in map(json.loads, open(f"{V}/runs/{n}.jsonl")) if e.get("type") == "end"}
def union(iv):
    out = []
    for a, b in sorted(iv):
        if out and a <= out[-1][1]: out[-1][1] = max(out[-1][1], b)
        else: out.append([a, b])
    return out
def minus(iv, cut):
    out = []
    for a, b in iv:
        for c, d in cut:
            if d <= a or c >= b: continue
            if c > a: out.append([a, c])
            a = max(a, d)
            if a >= b: break
        if a < b: out.append([a, b])
    return out
def uncovered(e, gap):
    turns = sorted(turns_of[e["id"]], key=lambda t: t[1]); order = []
    for spk, s, t in turns:
        if spk not in order: order.append(spk)
    res = []
    for k, spk in enumerate(order):
        talk = union([[s, t] for p, s, t in turns if p == spk])
        merged = []
        for a, b in talk:
            if merged and a - merged[-1][1] <= gap: merged[-1][1] = b
            else: merged.append([a, b])
        lines = union([[g["start"], g["end"]] for g in e.get("segments", []) if g["speaker"] == k])
        res += [(round(b - a, 2), k, a, b, not lines) for a, b in minus(merged, lines)]
    return res
def loss(a, b):
    cov_a = union([[g["start"], g["end"]] for g in a.get("segments", [])])
    cov_b = union([[g["start"], g["end"]] for g in b.get("segments", [])])
    out = []
    for s, t in minus(cov_a, cov_b):
        if t - s < 2: continue
        w = sum(len(g["text"].split()) for g in a["segments"] if s <= (g["start"] + g["end"]) / 2 <= t)
        out.append((round(t - s, 2), w, round(s, 2)))
    return out
if __name__ == "__main__":
    a = ld(sys.argv[1]); hours = sum(max(t for _, _, t in turns_of[i]) for i in a) / 3600
    print(f"{sys.argv[1]}: {len(a)} requests, {hours:.2f} h")
    for gap in (0, 0.5, 1.0):
        L = [u[0] for e in a.values() for u in uncovered(e, gap)]
        print(f"  gap {gap}: " + ", ".join(f">={d}s {sum(x >= d for x in L)}" for d in (1, 2, 3, 4, 5, 8, 12)) + f"; voices with no line {sum(1 for e in a.values() for u in uncovered(e, gap) if u[4])}")
    if len(sys.argv) > 2:
        b = ld(sys.argv[2]); tot = []
        for i in a:
            if i in b:
                for x in loss(a[i], b[i]): tot.append((i,) + x)
        print(f"  loss vs {sys.argv[2]}: {len(tot)} stretches >=2s, >=3s {sum(x[1] >= 3 for x in tot)}, words {sum(x[2] for x in tot)}")
        for x in sorted(tot, key=lambda x: -x[1])[:12]: print("   ", x)
