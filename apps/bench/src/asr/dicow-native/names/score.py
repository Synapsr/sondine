"""score.py: the study's measures for one condition, against today.
  score.py RUN SIZE HALF [--tau T] [--base base] [--json OUT]
RUN is a run name (runs/RUN-{summre,vox,trace}.jsonl). --tau applies C offline on a `check` run (τ in nats).
Measures by corpus: names found / spoken, invented (traps, others) per hour and per 100 traces, U-WER,
tcpWER (meetings), same voice as today, word start error vs the reference (meetings), loop events, language, wall time."""
import json, re, sys, math, argparse, statistics, collections
from pathlib import Path
W = Path("/Volumes/T7/Mac-dev/tmp/dicow-names")
ap = argparse.ArgumentParser(); ap.add_argument("run"); ap.add_argument("size"); ap.add_argument("half")
ap.add_argument("--tau", type=float); ap.add_argument("--base", default="base"); ap.add_argument("--json"); ap.add_argument("--corpora", default="summre,vox,trace")
ap.add_argument("--quiet", action="store_true")
a = ap.parse_args()
reqs = {r["id"]: r for r in json.load(open(W / "data/requests.json"))}
def toks(t):
    """Words, lower case: hyphens split, an elided article or pronoun its own word (« l'atlantique » is « l' atlantique »)."""
    t = t.lower().replace("’", "'").replace("_", " ").replace("-", " ")
    t = re.sub(r"\b(jusqu|lorsqu|puisqu|qu|[ldjnmstc])'", r"\1' ", t)
    return re.findall(r"[^\s.,;:!?«»\"()*…]+", t)
def load(run, corpus):
    p = W / f"runs/{run}-{corpus}.jsonl"
    return {e["id"]: e for e in map(json.loads, open(p))} if p.exists() else {}
def pieces(t): return t.split()
def apply_tau(e, words, tau):
    """C offline: replace, most probable first, never two over the same words, the weighed of the list's words above τ."""
    if e.get("type") != "end": return e
    low = {w.lower() for w in words}
    ws = [w for w in e.get("words", {}).get("weighed", []) if w["word"].lower() in low and w["delta"] > tau]
    ws.sort(key=lambda w: -w["delta"])
    segs = [dict(s) for s in e["segments"]]; parts = [pieces(s["text"]) for s in segs]
    # The words' times, per segment, in order.
    tk = e.get("tokens", []); per = []; i = 0
    for s, p in zip(segs, parts): per.append([dict(t) for t in tk[i:i + len(p)]]); i += len(p)
    taken = collections.defaultdict(set); edits = collections.defaultdict(list)
    for w in ws:
        k, p0, c = w["segment"], w["piece"], w["count"]
        span = set(range(p0, p0 + c))
        if span & taken[k] or " ".join(parts[k][p0:p0 + c]) != w["heard"]: continue
        taken[k] |= span; edits[k].append(w)
    for k, es in edits.items():
        for w in sorted(es, key=lambda w: -w["piece"]):
            p0, c = w["piece"], w["count"]
            parts[k][p0:p0 + c] = [w["form"]]
            if len(per[k]) >= p0 + c:
                t = per[k]; m = {"start": t[p0]["start"], "end": t[p0 + c - 1]["end"], "text": (" " if p0 > 0 else "") + w["form"]}
                t[p0:p0 + c] = [m]
        segs[k]["text"] = " ".join(parts[k])
    e = dict(e); e["segments"] = segs; e["tokens"] = [t for p in per for t in p]; e["text"] = " ".join(s["text"] for s in segs)
    e["replaced"] = sum(len(v) for v in edits.values())
    return e
def align(r, h):
    """Levenshtein alignment: list of (ref_word|None, hyp_word|None)."""
    n, m = len(r), len(h); D = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(n + 1): D[i][0] = i
    for j in range(m + 1): D[0][j] = j
    for i in range(1, n + 1):
        ri = r[i - 1]; Di = D[i]; Dp = D[i - 1]
        for j in range(1, m + 1):
            Di[j] = min(Dp[j] + 1, Di[j - 1] + 1, Dp[j - 1] + (ri != h[j - 1]))
    i, j, out = n, m, []
    while i > 0 or j > 0:
        if i > 0 and j > 0 and D[i][j] == D[i - 1][j - 1] + (r[i - 1] != h[j - 1]): out.append((i - 1, j - 1)); i -= 1; j -= 1
        elif i > 0 and D[i][j] == D[i - 1][j] + 1: out.append((i - 1, None)); i -= 1
        else: out.append((None, j - 1)); j -= 1
    return out[::-1]
def words_of(e):
    """The output's words with their voice and start, in segment order."""
    out = []; tk = e.get("tokens", []); i = 0
    for s in e.get("segments", []):
        p = pieces(s["text"])
        for k, w in enumerate(p):
            t = tk[i + k] if i + k < len(tk) else None
            for x in toks(w): out.append((x, s.get("speaker"), t["start"] if t else s["start"]))
        i += len(p)
    return out
def tcpwer(r, e):
    try:
        import meeteval
        ref = [{"session_id": "s", "speaker": str(s["speaker"]), "start_time": s["start"], "end_time": s["end"], "words": s["text"]} for s in r["ref_segments"] if s["text"]]
        hyp = [{"session_id": "s", "speaker": str(s["speaker"]), "start_time": s["start"], "end_time": s["end"], "words": " ".join(toks(s["text"]))} for s in e["segments"] if toks(s["text"])]
        res = meeteval.wer.tcpwer(meeteval.io.SegLST(ref), meeteval.io.SegLST(hyp), collar=5)
        v = res["s"]; return v.errors, v.length
    except Exception as x:
        print("tcpwer failed", x, file=sys.stderr); return None
out = {}
for corpus in a.corpora.split(","):
    run = load(a.run, corpus); base = load(a.base, corpus)
    ids = [i for i in run if i in reqs and (a.half == "all" or reqs[i]["half"] == int(a.half)) and i in base]
    if not ids: continue
    st = collections.Counter(); wall = [0.0, 0.0]; times_m = []; times_b = []; voice_same = [0, 0]; tcp = [0, 0, 0, 0]; lang = collections.Counter()
    hours = 0.0; examples = collections.defaultdict(list)
    for i in ids:
        r = reqs[i]; e = run[i]; b = base[i]
        if e.get("type") != "end" or b.get("type") != "end": st["failed"] += 1; continue
        L = [] if a.size == "none" else [w for w in r["lists"][a.size[:-2]] if r["roles"][w] != "trap"] if a.size.endswith("nt") else r["lists"][a.size]
        if a.tau is not None: e = apply_tau(e, [w[0].upper() + w[1:] for w in L], a.tau); st["replaced"] += e["replaced"]
        low = {w.lower(): r["roles"][w] for w in L}
        hours += r["dur"] / 3600; wall[0] += e["wall_s"]; wall[1] += b["wall_s"]
        ref = toks(r["ref"]); hw = words_of(e); hyp = [w for w, _, _ in hw]
        rc = collections.Counter(ref); hc = collections.Counter(hyp)
        for w, role in low.items():
            if role == "spoken":
                st["spoken"] += rc[w]; st["found"] += min(rc[w], hc[w])
                bw = collections.Counter(x for x, _, _ in words_of(b))[w]
                st["spoken_missed_today"] += max(0, rc[w] - min(rc[w], bw)); st["found_missed_today"] += max(0, min(rc[w], hc[w]) - min(rc[w], bw))
            extra = max(0, hc[w] - rc[w])
            if extra: st["inv_" + role] += extra; examples[role].append(f"{w}<-{i}")
        for x, y in align(ref, hyp):
            rw = ref[x] if x is not None else None; hw_ = hyp[y] if y is not None else None
            if rw is not None and rw in low: continue
            if rw is None and hw_ in low: continue
            if rw is not None: st["u_ref"] += 1
            if rw != hw_: st["u_err"] += 1
        # Voice and word times against today.
        bw = words_of(b); bwords = [w for w, _, _ in bw]
        for x, y in align(bwords, hyp):
            if x is not None and y is not None and bwords[x] == hyp[y]:
                voice_same[1] += 1; voice_same[0] += bw[x][1] == hw[y][1]
        if corpus == "summre":
            rws = [(w, s0) for s in r["ref_segments"] for s0, _, w0 in s.get("words", []) for w in toks(w0)]
            rr = [w for w, _ in rws]
            for x, y in align(rr, hyp):
                if x is not None and y is not None and rr[x] == hyp[y]: times_m.append(abs(hw[y][2] - rws[x][1]))
            for x, y in align(rr, bwords):
                if x is not None and y is not None and rr[x] == bwords[y]: times_b.append(abs(bw[y][2] - rws[x][1]))
            t = tcpwer(r, e); tb = tcpwer(r, b)
            if t and tb: tcp[0] += t[0]; tcp[1] += t[1]; tcp[2] += tb[0]; tcp[3] += tb[1]
        g = e.get("guard", {}); st["loops"] += g.get("retried", 0) + g.get("cut", 0)
        gb = b.get("guard", {}); st["loops_today"] += gb.get("retried", 0) + gb.get("cut", 0)
        lang[tuple(e.get("languages", []))] += 1; st["lang_changed"] += e.get("languages") != b.get("languages")
        st["text_changed"] += e["text"] != b["text"]
        wd = e.get("words", {}); st["broken"] += wd.get("broken", 0); st["flips"] += wd.get("flips", 0)
        st["n"] += 1
    res = {"n": st["n"], "hours": round(hours, 3), "found": st["found"], "spoken": st["spoken"],
           "found_pct": round(100 * st["found"] / st["spoken"], 1) if st["spoken"] else None,
           "found_of_missed_today": f'{st["found_missed_today"]}/{st["spoken_missed_today"]}',
           "inv_trap": st["inv_trap"], "inv_other": st["inv_other"], "inv_spoken_extra": st["inv_spoken"],
           "inv_per_h": round((st["inv_trap"] + st["inv_other"]) / hours, 2) if hours else None,
           "inv_per_100": round(100 * (st["inv_trap"] + st["inv_other"]) / st["n"], 2) if st["n"] else None,
           "uwer": round(100 * st["u_err"] / st["u_ref"], 2) if st["u_ref"] else None,
           "voice_same_pct": round(100 * voice_same[0] / voice_same[1], 2) if voice_same[1] else None,
           "loops": st["loops"], "loops_today": st["loops_today"], "lang_changed": st["lang_changed"], "text_changed": st["text_changed"],
           "replaced": st["replaced"], "broken": st["broken"], "flips": st["flips"], "failed": st["failed"],
           "wall_s": round(wall[0], 1), "wall_today_s": round(wall[1], 1), "time_pct": round(100 * (wall[0] / wall[1] - 1), 1) if wall[1] else None,
           "examples": {k: v[:8] for k, v in examples.items()}}
    if corpus == "summre":
        res["tcpwer"] = round(100 * tcp[0] / tcp[1], 2) if tcp[1] else None; res["tcpwer_today"] = round(100 * tcp[2] / tcp[3], 2) if tcp[3] else None
        res["word_start_ms"] = round(1000 * statistics.median(times_m), 1) if times_m else None
        res["word_start_today_ms"] = round(1000 * statistics.median(times_b), 1) if times_b else None
    out[corpus] = res
    if not a.quiet: print(corpus, json.dumps(res, ensure_ascii=False))
if a.json: json.dump(out, open(a.json, "w"), ensure_ascii=False, indent=1)
