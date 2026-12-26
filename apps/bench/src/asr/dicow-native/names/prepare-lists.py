"""prepare-lists.py : the requests of the study and their lists (20 ⊂ 100 ⊂ 500), in data/requests.json.
Corpora: VoxPopuli French cuts with a name (data/fr/manifest.json), SUMM-RE test in two 5-minute slices per meeting,
and up to 30 turns under 1.5 s per meeting as short traces. Lists: names spoken, then traps and others in the
pattern other, other, other, trap (a quarter of traps at most at every size)."""
import json, re, random, hashlib, subprocess, unicodedata, collections, pyarrow.parquet as pq
from pathlib import Path
D = Path("/Volumes/T7/Mac-dev/tmp/dicow-names/data"); S = Path("/Volumes/T7/Mac-dev/tmp/dicow-bench2/corpora/summre-test"); DIAR = Path("/Volumes/T7/Mac-dev/tmp/dicow-bench2/diar")
KEYS = "/Volumes/T7/Mac-dev/tmp/dicow-names/phonetic-keys"
def fold(w): return ''.join(c for c in unicodedata.normalize('NFD', w.lower()) if not unicodedata.combining(c))
def letters(w):
    f = fold(w).replace("'", "").replace("’", "").replace("-", "")
    return f if re.fullmatch(r"[a-z]{3,}", f) else None
_kc = {}
def keys(words):
    need = sorted({l for w in words if (l := letters(w)) and l not in _kc})
    if need:
        out = subprocess.run([KEYS], input="\n".join(need) + "\n", capture_output=True, text=True).stdout
        for line in out.splitlines(): a, b = line.split("\t"); _kc[a] = b
    return {w: _kc.get(letters(w)) if letters(w) else None for w in words}
def toks(t): return [w for w in re.findall(r"[^\s.,;:!?«»\"()*]+", t.lower().replace("_", " "))]
vox = json.load(open(D / "fr/manifest.json"))
# English VoxPopuli names: for traps only.
en = pq.ParquetFile(D / "vox/en-test.parquet").read(columns=['raw_text']).to_pylist()
low = set(); cap = collections.Counter()
for r in en:
    t = r['raw_text']
    for m in re.finditer(r"[^\W\d_][\w'’-]*", t):
        w = m.group(0)
        if w[0].islower(): low.add(w.lower())
        elif not re.search(r"(^|[.!?:;\"(]\s*)$", t[:m.start()]): cap[w] += 1
en_names = sorted({w.lower() for w in cap if w.lower() not in low and len(w) >= 3 and not w.isupper()})
fr_names = vox["names"]
pool = sorted(set(fr_names) | set(en_names))
vocab = set()  # every word of every reference: a respelling must not be one
for c in vox["cuts"]: vocab.update(toks(c["ref"]))
meetings = sorted(p.name for p in S.iterdir() if (p / "reference.json").exists())
refs = {m: json.load(open(S / m / "reference.json")) for m in meetings}
for m in meetings:
    for s in refs[m]["segments"]: vocab.update(toks(s["text"]))
name_key = collections.defaultdict(list)
for n, k in keys(pool).items():
    if k: name_key[k].append(n)
ALL_KEYS = keys(vocab)
# Spellings a product might take: the same sound, written another way (« kalm », « louez », « voilah »).
SUBS = [(r"c(?=[aou]|$)", "k"), (r"qu", "k"), (r"(?<=[aeiou])s(?=[aeiou])", "z"), (r"i", "y"), (r"f", "ph"), (r"ph", "f"),
        (r"k", "c"), (r"en", "an"), (r"an", "en"), (r"t", "th"), (r"eau|au", "o"), (r"o(?![uinm])", "au"), (r"e$", "ez"), (r"(?<=[aeiou])$", "h")]
def respell(w):
    f = letters(w)
    if not f: return []
    out = []
    for a, b in SUBS:
        for m in re.finditer(a, f):
            v = f[:m.start()] + b + f[m.end():]
            if v != f and v not in vocab and len(v) >= 4: out.append(v)
    ks = keys(out); return sorted({v for v in out if ks[v] == ALL_KEYS.get(w)})
EXPLICIT = {"rien": "ryan", "loué": "louez", "louer": "louez"}
def traps_for(words, rid):
    c = collections.Counter(w for w in words if letters(w) and len(letters(w)) >= 3)
    real, made = [], []
    for w, _ in c.most_common():
        if w in EXPLICIT: real.append((EXPLICIT[w], w))
        k = ALL_KEYS.get(w)
        for n in name_key.get(k, []):
            if fold(n) != fold(w): real.append((n, w))
        rs = respell(w)
        if rs: made.append((random.Random(rid + w).choice(rs), w))
    seen, out = set(), []
    for n, w in real + made:
        if n not in seen and n not in c: seen.add(n); out.append((n, w))
    return out
def lists(rid, spoken, words):
    traps = traps_for(words, rid); rng = random.Random(rid)
    tn = {n for n, _ in traps}; others = [n for n in pool if n not in spoken and n not in words and n not in tn]; rng.shuffle(others)
    order = list(spoken); roles = {n: "spoken" for n in spoken}; ti = oi = 0; trap_of = {}
    while len(order) < 500:
        take_trap = (len(order) - len(spoken)) % 4 == 3 and ti < len(traps)
        if take_trap: n, w = traps[ti]; ti += 1; roles[n] = "trap"; trap_of[n] = w
        else: n = others[oi]; oi += 1; roles[n] = "other"
        if n in order: continue
        order.append(n)
    out = {}
    for size in (20, 100, 500):
        l = order[:size]; rng2 = random.Random(f"{rid}:{size}"); l = l[:]; rng2.shuffle(l); out[size] = l
    return out, roles, trap_of
reqs = []
for c in vox["cuts"]:
    l, roles, trap_of = lists(c["id"], c["names"], toks(c["ref"]))
    reqs.append({"id": "vox:" + c["id"], "corpus": "vox", "half": c["half"], "pcm": c["pcm"], "dur": c["dur"], "turns": [[0, 0.0, round(c["dur"], 3)]],
                 "ref": " ".join(toks(c["ref"])), "spoken": c["names"], "lists": l, "roles": roles, "trap_of": trap_of})
for i, m in enumerate(meetings):
    half = i % 2; r = refs[m]; pcm = str(S / m / r["mix"]["pcm"]); diar = json.load(open(DIAR / f"{m}.json"))["segments"]
    for t0 in (120.0, 720.0):
        t1 = t0 + 300.0
        segs = [s for s in r["segments"] if s["start"] >= t0 and s["end"] <= t1]
        turns = [[int(s["speaker"]), round(max(0, s["start"] - t0), 3), round(min(300.0, s["end"] - t0), 3)] for s in diar if s["end"] > t0 and s["start"] < t1]
        turns = [t for t in turns if t[2] > t[1]]
        words = [w for s in segs for w in toks(s["text"])]
        rid = f"summre:{m}:{int(t0)}"; l, roles, trap_of = lists(rid, [], words)
        reqs.append({"id": rid, "corpus": "summre", "half": half, "pcm": pcm, "start": t0, "end": t1, "dur": 300.0, "turns": turns,
                     "ref": " ".join(words), "ref_segments": [{"speaker": s["speaker"], "start": s["start"] - t0, "end": s["end"] - t0, "text": " ".join(toks(s["text"])), "words": [[a - t0, b - t0, w] for a, b, w in s.get("words", [])]} for s in segs],
                     "spoken": [], "lists": l, "roles": roles, "trap_of": trap_of})
    segs = r["segments"]
    clean = []
    for k, s in enumerate(segs):
        d = s["end"] - s["start"]
        if not (0.3 <= d < 1.5) or not toks(s["text"]): continue
        if any(o is not s and o["start"] < s["end"] + 0.3 and o["end"] > s["start"] - 0.3 for o in segs): continue
        clean.append(s)
    random.Random(m).shuffle(clean)
    for s in clean[:30]:
        a = max(0.0, s["start"] - 0.1); b = s["end"] + 0.1; words = toks(s["text"])
        rid = f"trace:{m}:{s['start']:.2f}"; l, roles, trap_of = lists(rid, [], words)
        reqs.append({"id": rid, "corpus": "trace", "half": half, "pcm": pcm, "start": round(a, 3), "end": round(b, 3), "dur": round(b - a, 3),
                     "turns": [[0, 0.0, round(b - a, 3)]], "ref": " ".join(words), "spoken": [], "lists": l, "roles": roles, "trap_of": trap_of})
# English control: VoxPopuli English cuts with a name, built last so the French lists stay as they were.
ven = json.load(open(D / "en/manifest.json"))
for c in ven["cuts"]: vocab.update(toks(c["ref"]))
ALL_KEYS.update(keys(set(vocab) - set(ALL_KEYS)))
for c in ven["cuts"]:
    l, roles, trap_of = lists("en:" + c["id"], c["names"], toks(c["ref"]))
    reqs.append({"id": "voxen:" + c["id"], "corpus": "voxen", "half": c["half"], "pcm": c["pcm"], "dur": c["dur"], "turns": [[0, 0.0, round(c["dur"], 3)]],
                 "ref": " ".join(toks(c["ref"])), "spoken": c["names"], "lists": l, "roles": roles, "trap_of": trap_of})
json.dump(reqs, open(D / "requests.json", "w"), ensure_ascii=False)
cnt = collections.Counter((r["corpus"], r["half"]) for r in reqs); print(cnt)
for size in (20, 100, 500):
    tr = [sum(1 for n in r["lists"][size] if r["roles"][n] == "trap") for r in reqs]
    print(size, "traps per request", sum(tr) / len(tr), "spoken", sum(len(r["spoken"]) for r in reqs))
print(len(pool), "names in the pool,", len(en_names), "English")
ex = [r for r in reqs if r["corpus"] == "trace"][:3]
for r in ex: print(r["ref"], [(n, r["trap_of"][n]) for n in r["lists"][20] if r["roles"][n] == "trap"])
