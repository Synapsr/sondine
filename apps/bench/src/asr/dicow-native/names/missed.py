"""missed.py: today's missed names in VoxPopuli, what DiCoW wrote in their place, and whether C could see it (key equal or one edit)."""
import json, re, sys, subprocess, collections
sys.argv = [sys.argv[0], "base", "100", "all"]
exec(open("/Volumes/T7/Mac-dev/tmp/dicow-names/scripts/score.py").read().split("out = {}")[0])
K = "/Volumes/T7/Mac-dev/tmp/dicow-names/phonetic-keys"
import unicodedata
def letters(w):
    f = ''.join(c for c in unicodedata.normalize('NFD', w.lower()) if not unicodedata.combining(c)).replace("'", "").replace("-", "")
    return f if re.fullmatch(r"[a-z]{3,}", f) else None
def key(w):
    l = letters(w)
    return subprocess.run([K], input=l + "\n", capture_output=True, text=True).stdout.split("\t")[1].strip() if l else None
def ed(a, b):
    r = list(range(len(b) + 1))
    for i in range(1, len(a) + 1):
        d, r[0] = r[0], i
        for j in range(1, len(b) + 1): u = r[j]; r[j] = min(r[j] + 1, r[j - 1] + 1, d + (a[i - 1] != b[j - 1])); d = u
    return r[-1]
def near(h, n):
    if not h or not n: return False
    return h == n or (len(h) >= 5 and len(n) >= 5 and h[0] == n[0] and ed(h, n) == 1)
base = load("base", "vox"); cnt = collections.Counter(); rows = []
for i, e in base.items():
    r = reqs[i]; ref = toks(r["ref"]); hyp = [w for w, _, _ in words_of(e)]
    al = align(ref, hyp)
    for n in r["spoken"]:
        for k, (x, y) in enumerate(al):
            if x is None or ref[x] != n or (y is not None and hyp[y] == n): continue
            # The words written around the name's place: the hyp words aligned to it, up to 3 with the insertions beside it.
            ys = [yy for xx, yy in al[max(0, k - 1):k + 2] if yy is not None and (xx is None or xx == x)]
            heard = [hyp[yy] for yy in ys] if ys else []
            kn = key(n); best = None
            for a in range(len(heard)):
                for b in range(a + 1, min(len(heard), a + 3) + 1):
                    kh = key("".join(heard[a:b]))
                    if near(kh, kn): best = " ".join(heard[a:b])
            cnt["missed"] += 1; cnt["c_sees" if best else "c_blind"] += 1
            rows.append((n, " ".join(heard) or "∅", kn, best))
print(dict(cnt))
for row in rows[:60]: print(row)
