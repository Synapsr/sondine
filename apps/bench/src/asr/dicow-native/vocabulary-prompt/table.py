"""table.py : the report's tables from scores/*.json (score.py --json) and lost.py's counts."""
import json, os, subprocess, sys
ROOT = os.environ["DICOW_BENCH_ROOT"]
V = f"{ROOT}/dicow-vocab"
def sc(name):
    out = {}
    for f in (f"{V}/scores/{name}.json", f"{V}/scores/{name}-trace.json"):
        if os.path.exists(f): out.update(json.load(open(f)))
    return out
def lost(run):
    r = subprocess.run([sys.executable, f"{V}/scripts/lost.py", run], capture_output=True, text=True, cwd=V).stdout.split()
    return (int(r[r.index("half:") + 1]), int(r[r.index("emptied:") + 1])) if "half:" in r else None
f = lambda x, d=1: "—" if x is None else f"{x:.{d}f}"
print("| Prompt, words | Names found (VoxPopuli) | Invented: meetings, VoxPopuli, traces | WER outside names | tcpWER | Cuts under half, traces emptied | Same voice | Loops |")
print("| --- | --- | --- | --- | --- | --- | --- | --- |")
s = sc("a20"); print(f"| today | {f(s['vox']['found_today_pct'])} % | {s['summre']['inv_today']}, {s['vox']['inv_today']}, 0 | {f(s['vox']['uwer_today'],2)} % | {f(s['summre']['tcpwer_today'],2)} % | 0, 0 | 100 % | 0 |")
for p, runs in (("prompt/1", ("a20", "a50", "a100")), ("prompt/2", ("p2-a20", "p2-a50", "p2-a100")), ("prompt/3", ("p3-a20",)), ("prompt/4", ("p4-a20",))):
    for r in runs:
        s = sc(r)
        if "vox" not in s: continue
        n = r.split("a")[-1]
        lv = lost(f"{r}-vox"); lt = lost(f"{r}-trace") if "trace" in s else None
        tr = s.get("trace", {})
        print(f"| {p}, {n} | {f(s['vox']['found_pct'])} % | {s['summre']['inv']}, {s['vox']['inv']}, {tr.get('inv','—')} | {f(s['vox']['uwer'],2)} % | {f(s['summre']['tcpwer'],2)} % | {lv[0]}, {lt[1] if lt else '—'} | {f(s['summre']['voice_same_pct'],2)} % | {s['summre']['loops']+s['vox']['loops']} |")
