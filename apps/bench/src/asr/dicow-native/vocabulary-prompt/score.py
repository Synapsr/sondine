"""score.py RUN SIZE [--base RUN] [--corpora summre,vox,trace] [--half all|0|1] [--json OUT]
The measures of dicow-vocabulary-prompt-2026-12-24.md for one condition against today.
RUN names runs/RUN-{corpus}.jsonl here; --base names a run here too (default none), or dicow-names:NAME for the
earlier study's runs. SIZE is a key of lists.json's per-request lists (20, 50, 100, rev50, trap100), or none.
Inventions are counted for the run and for the base with the same list, so « beyond today » is their difference."""
import json, re, sys, argparse, statistics, collections
from pathlib import Path
import os
ROOT = os.environ["DICOW_BENCH_ROOT"]
V = Path(f"{ROOT}/dicow-vocab"); N = Path(f"{ROOT}/dicow-names")
ap = argparse.ArgumentParser(); ap.add_argument("run"); ap.add_argument("size")
ap.add_argument("--base", default="none"); ap.add_argument("--corpora", default="summre,vox,trace")
ap.add_argument("--half", default="all"); ap.add_argument("--json"); ap.add_argument("--quiet", action="store_true")
a = ap.parse_args()
reqs = {r["id"]: r for r in json.load(open(N / "data/requests.json"))}
lists = json.load(open(V / "lists.json"))["requests"]

def toks(t):
    """Words, lower case: hyphens split, an elided article or pronoun its own word (as the earlier study)."""
    t = t.lower().replace("’", "'").replace("_", " ").replace("-", " ")
    t = re.sub(r"\b(jusqu|lorsqu|puisqu|qu|[ldjnmstc])'", r"\1' ", t)
    return re.findall(r"[^\s.,;:!?«»\"()*…]+", t)

def load(run, corpus):
    p = N / f"runs/{run[12:]}-{corpus}.jsonl" if run.startswith("dicow-names:") else V / f"runs/{run}-{corpus}.jsonl"
    return {e["id"]: e for e in map(json.loads, open(p))} if p.exists() else {}

def align(r, h):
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
        p = s["text"].split()
        for k, w in enumerate(p):
            t = tk[i + k] if i + k < len(tk) else None
            for x in toks(w): out.append((x, s.get("speaker"), t["start"] if t else s["start"]))
        i += len(p)
    return out

def tcpwer(r, e):
    import meeteval
    ref = [{"session_id": "s", "speaker": str(s["speaker"]), "start_time": s["start"], "end_time": s["end"], "words": s["text"]} for s in r["ref_segments"] if s["text"]]
    hyp = [{"session_id": "s", "speaker": str(s["speaker"]), "start_time": s["start"], "end_time": s["end"], "words": " ".join(toks(s["text"]))} for s in e["segments"] if toks(s["text"])]
    if not hyp: return 0, sum(len(toks(s["text"])) for s in r["ref_segments"])
    v = meeteval.wer.tcpwer(meeteval.io.SegLST(ref), meeteval.io.SegLST(hyp), collar=5)["s"]
    return v.errors, v.length

def inventions(e, low, rc, turns):
    """Occurrences of a listed word (not spoken) in the output beyond the reference, with where they fall."""
    # The output's voice k is the k-th speaker of the turns by first appearance (dicow_voice_mask).
    order = []
    for spk, s, t in sorted(turns, key=lambda x: x[1]):
        if spk not in order: order.append(spk)
    talk = collections.Counter()
    for spk, s, t in turns: talk[order.index(spk)] += t - s
    c = collections.Counter(); first = quiet = 0; ex = []
    for w, spk, t in words_of(e):
        if w in low: c[w] += 1
    total = 0
    for w, k in c.items():
        extra = max(0, k - rc[w])
        if not extra: continue
        total += extra; ex.append(w)
        # Where: the last `extra` occurrences are those beyond the reference (rc is 0 for every word not spoken).
        occ = [(spk, t) for x, spk, t in words_of(e) if x == w][-extra:]
        first += sum(1 for _, t in occ if t < 10); quiet += sum(1 for spk, _ in occ if talk[spk] < 10)
    return total, first, quiet, ex

out = {}
for corpus in a.corpora.split(","):
    run = load(a.run, corpus); base = load(a.base, corpus)
    ids = [i for i in run if i in reqs and i in base and (a.half == "all" or str(reqs[i]["half"]) == a.half)]
    if not ids: continue
    st = collections.Counter(); wall = [0.0, 0.0]; tm = []; tb = []; vs = [0, 0]; tcp = [0, 0, 0, 0]; hours = 0.0
    ex = collections.Counter(); identical = 0; diffs = []
    for i in ids:
        r = reqs[i]; e = run[i]; b = base[i]
        if e.get("type") != "end" or b.get("type") != "end": st["failed"] += 1; continue
        st["n"] += 1; hours += float(r["dur"]) / 3600; wall[0] += e["wall_s"]; wall[1] += b["wall_s"]
        strip = lambda x: {k: v for k, v in x.items() if k not in ("wall_s", "audio_s")}
        if strip(e) == strip(b): identical += 1
        elif len(diffs) < 5: diffs.append(i)
        if a.size == "none": L = []; roles = {}
        else:
            L = lists[i]["lists"][a.size]; roles = lists[i]["trap_roles" if a.size.startswith("trap") else "roles"]
        low = {w.lower(): roles.get(w.lower(), "other") for w in L}
        ref = toks(r["ref"]); rc = collections.Counter(ref); hw = words_of(e); hyp = [w for w, _, _ in hw]; hc = collections.Counter(hyp)
        bw = words_of(b); bwords = [w for w, _, _ in bw]; bc = collections.Counter(bwords)
        for w, role in low.items():
            if role == "spoken":
                st["spoken"] += rc[w]; st["found"] += min(rc[w], hc[w]); st["found_today"] += min(rc[w], bc[w])
                st["spoken_extra"] += max(0, hc[w] - rc[w])
        notspoken = {w for w, role in low.items() if role != "spoken"}
        n_e, f_e, q_e, x_e = inventions(e, notspoken, rc, r["turns"])
        n_b, f_b, q_b, _ = inventions(b, notspoken, rc, r["turns"])
        st["inv"] += n_e; st["inv_first10"] += f_e; st["inv_quiet"] += q_e
        st["inv_today"] += n_b; st["inv_first10_today"] += f_b; st["inv_quiet_today"] += q_b
        st["req_inv"] += n_e > 0; st["req_inv_today"] += n_b > 0
        for w in x_e: ex[w] += 1
        for w in x_e: st["inv_" + low[w]] += 1
        for refw, hypw, key in ((ref, hyp, "u"), (ref, bwords, "ub")):
            for x, y in align(refw, hypw):
                rw = refw[x] if x is not None else None; h = hypw[y] if y is not None else None
                if (rw is not None and rw in low) or (rw is None and h in low): continue
                if rw is not None: st[key + "_ref"] += 1
                if rw != h: st[key + "_err"] += 1
        for x, y in align(bwords, hyp):
            if x is not None and y is not None and bwords[x] == hyp[y]: vs[1] += 1; vs[0] += bw[x][1] == hw[y][1]
        if corpus == "summre":
            rws = [(w, s0) for s in r["ref_segments"] for s0, _, w0 in s.get("words", []) for w in toks(w0)]; rr = [w for w, _ in rws]
            for x, y in align(rr, hyp):
                if x is not None and y is not None and rr[x] == hyp[y]: tm.append(abs(hw[y][2] - rws[x][1]))
            for x, y in align(rr, bwords):
                if x is not None and y is not None and rr[x] == bwords[y]: tb.append(abs(bw[y][2] - rws[x][1]))
            t = tcpwer(r, e); u = tcpwer(r, b); tcp[0] += t[0]; tcp[1] += t[1]; tcp[2] += u[0]; tcp[3] += u[1]
        g = e.get("guard", {}); st["loops"] += g.get("retried", 0) + g.get("cut", 0)
        g = b.get("guard", {}); st["loops_today"] += g.get("retried", 0) + g.get("cut", 0)
        st["lang_changed"] += e.get("languages") != b.get("languages"); st["text_changed"] += e["text"] != b["text"]
        w = e.get("words") if isinstance(e.get("words"), dict) else {}
        for k in ("given", "kept", "prompt_tokens", "again", "lines"): st["w_" + k] += w.get(k, 0)
        st["req_again"] += w.get("again", 0) > 0
    pct = lambda x, y: round(100 * x / y, 2) if y else None
    res = {"n": st["n"], "hours": round(hours, 3), "identical_to_base": identical, "differs": diffs, "failed": st["failed"],
           "found": st["found"], "found_today": st["found_today"], "spoken": st["spoken"],
           "found_pct": pct(st["found"], st["spoken"]), "found_today_pct": pct(st["found_today"], st["spoken"]), "spoken_extra": st["spoken_extra"],
           "inv": st["inv"], "inv_today": st["inv_today"], "inv_by_role": {k[4:]: v for k, v in st.items() if k in ("inv_product", "inv_other", "inv_trap")},
           "inv_per_h": round(st["inv"] / hours, 2) if hours else None, "inv_today_per_h": round(st["inv_today"] / hours, 2) if hours else None,
           "inv_first10": st["inv_first10"], "inv_first10_today": st["inv_first10_today"], "inv_quiet": st["inv_quiet"], "inv_quiet_today": st["inv_quiet_today"],
           "req_inv": st["req_inv"], "req_inv_today": st["req_inv_today"],
           "uwer": pct(st["u_err"], st["u_ref"]), "uwer_today": pct(st["ub_err"], st["ub_ref"]),
           "voice_same_pct": pct(vs[0], vs[1]), "loops": st["loops"], "loops_today": st["loops_today"],
           "lang_changed": st["lang_changed"], "text_changed": st["text_changed"],
           "words": {k[2:]: v for k, v in st.items() if k.startswith("w_")}, "req_again": st["req_again"],
           "wall_s": round(wall[0], 1), "wall_today_s": round(wall[1], 1), "time_pct": round(100 * (wall[0] / wall[1] - 1), 1) if wall[1] else None,
           "invented_words": dict(ex.most_common(12))}
    if corpus == "summre":
        res["tcpwer"] = pct(tcp[0], tcp[1]); res["tcpwer_today"] = pct(tcp[2], tcp[3])
        res["word_start_ms"] = round(1000 * statistics.median(tm), 1) if tm else None
        res["word_start_today_ms"] = round(1000 * statistics.median(tb), 1) if tb else None
    out[corpus] = res
    if not a.quiet: print(corpus, json.dumps(res, ensure_ascii=False))
if a.json: json.dump(out, open(a.json, "w"), ensure_ascii=False, indent=1)
