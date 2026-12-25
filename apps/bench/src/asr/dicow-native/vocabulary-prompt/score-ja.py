"""score-ja.py : Japanese, prompt/3's worker without words and with 20: how often each guard fires, the character
error rate against FLEURS's text (punctuation and spaces aside), the language chosen, and the text tokens a second of
the lines of 4 s or more without words. Needs the `tokenizers` package and DiCoW's tokenizer.json."""
import json, os, re, sys, unicodedata, collections
from tokenizers import Tokenizer
ROOT = os.environ["DICOW_BENCH_ROOT"]; V = f"{ROOT}/dicow-vocab"
tok = Tokenizer.from_file(f"{ROOT}/dicow-readable/hf-src/tokenizer.json")
refs = json.load(open(f"{V}/jobs/ja-refs.json"))
ld = lambda n: {e["id"]: e for e in map(json.loads, open(f"{V}/runs/{n}.jsonl"))}
none, words = ld("p3-ja-none"), ld("p3-ja-20")
norm = lambda t: "".join(c for c in unicodedata.normalize("NFKC", t) if not (unicodedata.category(c)[0] in "PZ" or c.isspace()))
def edits(a, b):
    prev = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        cur = [i]
        for j, y in enumerate(b, 1): cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x != y)))
        prev = cur
    return prev[-1]
out = {}
for name, run in (("none", none), ("20", words)):
    e = n = 0; g = collections.Counter(); lang = collections.Counter(); changed = 0
    for i, x in run.items():
        r = norm(refs[i]); h = norm(x.get("text", "")); e += edits(r, h); n += len(r)
        lang[tuple(x.get("languages", []))] += 1
        for k in ("again", "hollow", "hollow_kept", "uncovered", "uncovered_added"):
            v = x.get("words", {}).get(k, 0); g[k] += v; g[k + "_utterances"] += v > 0
        changed += x.get("text") != none[i].get("text")
    out[name] = {"utterances": len(run), "cer": round(100 * e / n, 2), "languages": {"+".join(k): v for k, v in lang.items()},
                 "guards": dict(g), "text_changed": changed}
rates = sorted(len(tok.encode(" " + s["text"].strip(), add_special_tokens=False).ids) / (s["end"] - s["start"])
               for x in none.values() for s in x.get("segments", []) if s["end"] - s["start"] >= 4 and s["text"].strip())
out["lines_4s_without_words"] = {"n": len(rates), "under_1.5": sum(r < 1.5 for r in rates), "lowest": [round(r, 2) for r in rates[:5]],
                                 "median": round(rates[len(rates) // 2], 2) if rates else None}
print(json.dumps(out, ensure_ascii=False, indent=1))
