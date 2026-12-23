"""vocabulary-kinds.py SIZE HALF: on VoxPopuli FR, the words vocabulary/4 replaced with a trap of the list after today, by the
place of the word replaced: first word of a sentence (capitalised for that), capitalised mid-sentence (part of a title or
an institution, as « Conseil européen »), or lower case. Counted only, from the runs already made; no new decoding."""
import sys, json, difflib, collections
size, half = sys.argv[1], int(sys.argv[2])
req = {r["id"]: r for r in json.load(open("data/requests.json")) if r["corpus"] == "vox" and r["half"] == half}
def load(run): return {e["id"]: e for e in map(json.loads, open(f"runs/{run}-vox.jsonl")) if e.get("type") == "end"}
base, voc = load("base"), load(f"basevocab{size}")
def core(w): return w.strip(".,;:!?«»\"()").split("'")[-1].split("’")[-1]
kinds = collections.Counter(); ex = collections.defaultdict(list); fromcommon = 0
for i, r in req.items():
    if i not in voc or i not in base: continue
    traps = {w for w in r["lists"][size] if r["roles"].get(w) == "trap"}
    a, b = base[i]["text"].split(), voc[i]["text"].split()
    for op, i1, i2, j1, j2 in difflib.SequenceMatcher(a=a, b=b, autojunk=False).get_opcodes():
        if op != "replace": continue
        for k, m in zip(range(i1, i2), range(j1, j2)):
            new = core(b[m]).lower()
            if new not in traps: continue
            old = a[k]; c = core(old)
            fromcommon += r["trap_of"].get(new, "") == c.lower()
            if not c[:1].isupper(): kind = "lower case"
            elif k == 0 or a[k-1][-1] in ".!?:": kind = "sentence start"
            else: kind = "capitalised mid-sentence"
            kinds[kind] += 1
            if len(ex[kind]) < 8: ex[kind].append(f"{old} -> {b[m]}")
print(dict(kinds), "total", sum(kinds.values()), "trap made from the word replaced:", fromcommon)
for k, v in ex.items(): print(" ", k, v)
# Of the capitalised mid-sentence ones: a common word (written in lower case somewhere in today's VoxPopuli FR text, as
# « conseil », « parlement ») or a name (never in lower case there, as « Canada », « Chine »).
lowseen = {core(w).lower() for e in base.values() for w in e["text"].split() if core(w)[:1].islower()}
split = collections.Counter()
for i, r in req.items():
    if i not in voc or i not in base: continue
    traps = {w for w in r["lists"][size] if r["roles"].get(w) == "trap"}
    a, b = base[i]["text"].split(), voc[i]["text"].split()
    for op, i1, i2, j1, j2 in difflib.SequenceMatcher(a=a, b=b, autojunk=False).get_opcodes():
        if op != "replace": continue
        for k, m in zip(range(i1, i2), range(j1, j2)):
            c = core(a[k])
            if core(b[m]).lower() in traps and c[:1].isupper() and not (k == 0 or a[k-1][-1] in ".!?:"):
                split["common word" if c.lower() in lowseen else "name"] += 1
print("capitalised mid-sentence:", dict(split))
