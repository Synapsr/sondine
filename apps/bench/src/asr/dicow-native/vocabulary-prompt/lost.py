"""lost.py RUN... : requests that came out with under half of today's words, or empty (RUN is runs/RUN.jsonl, against runs/none-CORPUS.jsonl)."""
import json, sys
import os
ROOT = os.environ["DICOW_BENCH_ROOT"]
V=f'{ROOT}/dicow-vocab/runs/'
def ld(n): return {e['id']:e for e in map(json.loads,open(V+n))}
for run in sys.argv[1:]:
    corp=run.split('-')[-1]; a=ld(run+'.jsonl'); b=ld(f'none-{corp}.jsonl'); n=h=lost=tot=0; emp=0
    for i in a:
        if i not in b: continue
        wa=len(a[i]['text'].split()); wb=len(b[i]['text'].split()); n+=1; tot+=wb
        if wb>=2 and wa<0.5*wb: h+=1; lost+=wb-wa
        if wb>0 and wa==0: emp+=1
    print(run,n,'under half:',h,'emptied:',emp,'words lost',lost,'of',tot)
