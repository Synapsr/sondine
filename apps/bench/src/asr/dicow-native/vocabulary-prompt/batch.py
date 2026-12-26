"""batch.py WORKER MODEL JOBS.jsonl OUT.jsonl [worker args...]
Each job: {"id", "pcm" (s16le 16 kHz path), "start", "end" (s, optional), "turns" [[spk,s,e]...] (relative), "words" [...] (optional), "language" (optional)}.
One worker process for all jobs, under the shared DiCoW GPU lock and nice; jobs already in OUT are skipped (resume).
Writes one line per job: the worker's `end` plus wall_s, audio_s. The process's peak footprint goes in OUT.meta.json."""
import base64, json, os, subprocess, sys, time, re
from pathlib import Path
worker, model, jobs_path, out_path, *wargs = sys.argv[1:]
ROOT = os.environ["DICOW_BENCH_ROOT"]
L = Path(f"{ROOT}/dicow-gpu.lock")
def take_lock(what):
    while True:
        try:
            L.mkdir(); (L / "pid").write_text(str(os.getpid())); (L / "owner").write_text("dicow-vocab: " + what); return
        except FileExistsError:
            try:
                p = int((L / "pid").read_text())
                os.kill(p, 0)
            except (ValueError, FileNotFoundError):
                time.sleep(5); continue
            except ProcessLookupError:
                time.sleep(20)
                try:
                    if int((L / "pid").read_text()) == p: subprocess.run(["rm", "-rf", str(L)])
                except Exception: pass
                continue
            time.sleep(15)
def free_lock():
    try:
        if int((L / "pid").read_text()) == os.getpid(): subprocess.run(["rm", "-rf", str(L)])
    except Exception: pass
done = set()
if os.path.exists(out_path):
    for line in open(out_path):
        try: done.add(json.loads(line)["id"])
        except Exception: pass
jobs = [json.loads(l) for l in open(jobs_path) if l.strip()]
jobs = [j for j in jobs if j["id"] not in done]
if not jobs: print("nothing to do", out_path); sys.exit(0)
take_lock(f"{Path(out_path).name}, {len(jobs)} requests")
try:
    err = open(out_path + ".err", "a")
    p = subprocess.Popen(["nice", "-n", "10", "/usr/bin/time", "-l", worker, "worker", model, *wargs], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=err, text=True)
    r = json.loads(p.stdout.readline()); assert r["type"] == "ready", r
    out = open(out_path, "a"); pcms = {}
    for n, j in enumerate(jobs):
        if j["pcm"] not in pcms: pcms = {j["pcm"]: Path(j["pcm"]).read_bytes()}
        pcm = pcms[j["pcm"]]
        a = int(j.get("start", 0) * 16000) * 2; b = int(j["end"] * 16000) * 2 if "end" in j else len(pcm)
        pcm = pcm[a:b]
        for i, o in enumerate(range(0, len(pcm), 320000)):
            p.stdin.write(json.dumps({"type": "chunk", "id": j["id"], "seq": i, "pcm": base64.b64encode(pcm[o:o + 320000]).decode()}) + "\n")
        req = {"type": "transcribe", "id": j["id"], "sample_rate": 16000, "timestamps": True, "speakers": True, "turns": j["turns"]}
        if j.get("words") is not None: req["words"] = j["words"]
        if j.get("language"): req["language"] = j["language"]
        s = time.perf_counter(); p.stdin.write(json.dumps(req, ensure_ascii=False) + "\n"); p.stdin.flush()
        while True:
            e = json.loads(p.stdout.readline())
            if e["type"] in ("end", "error", "cancelled") and e.get("id") == j["id"]: break
        e["wall_s"] = round(time.perf_counter() - s, 3); e["audio_s"] = round(len(pcm) / 32000, 3)
        out.write(json.dumps(e, ensure_ascii=False) + "\n"); out.flush()
        if n % 25 == 0: print(f"{Path(out_path).name} {n+1}/{len(jobs)}", flush=True)
    p.stdin.close(); p.wait(); err.flush()
    t = open(out_path + ".err").read(); g = re.findall(r"(\d+)\s+peak memory footprint", t)
    json.dump({"peak_bytes": int(g[-1]) if g else None, "load_ms": r["load_ms"], "args": wargs}, open(out_path + ".meta.json", "w"))
finally:
    free_lock()
print("done", out_path)
