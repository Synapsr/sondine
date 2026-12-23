"""prepare-voxpopuli.py LANG OUTDIR PARQUET... : VoxPopuli cuts that hold a rare name, as s16le PCM, and their manifest.
A name: a word capitalised mid-sentence in raw_text, never lower case in the given splits, in at most 3 cuts,
3 letters or more, not all capitals; kept for a cut when its lower case is a word of normalized_text."""
import sys, re, json, io, collections, hashlib, numpy as np, soundfile as sf, pyarrow.parquet as pq
from pathlib import Path
lang, outdir, *srcs = sys.argv[1:]
out = Path(outdir); (out / "pcm").mkdir(parents=True, exist_ok=True)
rows = []
for src in srcs:
    split = Path(src).stem
    for r in pq.ParquetFile(src).read(columns=['audio_id','raw_text','normalized_text','speaker_id']).to_pylist():
        r["split"] = split; rows.append(r)
W = re.compile(r"[^\W\d_][\w'’-]*", re.U)
lower = collections.Counter(); cap = collections.defaultdict(set)
for r in rows:
    t = r['raw_text']
    for m in W.finditer(t):
        w = m.group(0)
        if w[0].islower(): lower[w.lower()] += 1
        elif not re.search(r"(^|[.!?:;«\"(]\s*)$", t[:m.start()]): cap[w].add(r['audio_id'])
for r in rows:
    for m in W.finditer(r['raw_text']):
        lower[m.group(0).lower()] += 0
names = {w for w, ids in cap.items() if w.lower() not in {k for k, v in lower.items() if v > 0} and len(ids) <= 3 and len(w) >= 3 and not w.isupper()}
def toks(t): return re.findall(r"[^\s.,;:!?«»\"()]+", t.lower())
man = []; pool = set()
for r in rows:
    nt = toks(r['normalized_text']); here = sorted({w.lower() for w in names if w in r['raw_text'] and w.lower() in nt})
    pool.update(w.lower() for w in names)
    if not here: continue
    man.append({"id": r['audio_id'], "split": r['split'], "speaker": r['speaker_id'], "session": r['audio_id'].split('_')[0], "ref": r['normalized_text'], "raw": r['raw_text'], "names": here})
keep = {m["id"] for m in man}
for src in srcs:
    f = pq.ParquetFile(src)
    for b in f.iter_batches(batch_size=64, columns=['audio_id', 'audio']):
        for r in b.to_pylist():
            if r['audio_id'] not in keep: continue
            x, sr = sf.read(io.BytesIO(r['audio']['bytes']), dtype='float32')
            if x.ndim > 1: x = x.mean(1)
            assert sr == 16000, sr
            (out / "pcm" / (re.sub(r'[^\w.-]', '_', r['audio_id']) + ".pcm")).write_bytes((np.clip(x, -1, 1) * 32767).astype('<i2').tobytes())
for m in man:
    m["pcm"] = str(out / "pcm" / (re.sub(r'[^\w.-]', '_', m['id']) + ".pcm")); m["dur"] = Path(m["pcm"]).stat().st_size / 32000
    who = m["speaker"] if m["speaker"] not in (None, "None") else "session:" + m["session"]
    m["half"] = int(hashlib.sha256(who.encode()).hexdigest(), 16) % 2
json.dump({"names": sorted(pool), "cuts": man}, open(out / "manifest.json", "w"), ensure_ascii=False)
print(len(rows), "rows", len(names), "names", len(man), "cuts", round(sum(m["dur"] for m in man) / 3600, 2), "h", collections.Counter(m["half"] for m in man))
