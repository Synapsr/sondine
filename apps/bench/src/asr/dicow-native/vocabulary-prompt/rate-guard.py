"""rate-guard.py : the guard on the rate of words tried offline on prompt/1 and set aside: a voice's 30 s window under a
threshold of words per second of its speech, with the list of 20 and today; how many of the truncated requests it catches."""
import json, collections
import os
ROOT = os.environ["DICOW_BENCH_ROOT"]
V=f'{ROOT}/dicow-vocab/runs/'; N=f'{ROOT}/dicow-names/data/requests.json'
reqs={r['id']:r for r in json.load(open(N))}
def ld(n): return {e['id']:e for e in map(json.loads,open(V+n))}
def cells(e,r):
    """(window, voice) -> (speech s, words) ; a word belongs to the window of its segment's middle."""
    out={}
    dur=float(r['dur'])
    for spk,s,t in r['turns']:
        w=0
        while w<dur:
            o=max(0,min(t,w+30)-max(s,w))
            if o>0: k=(w,spk); sp,n=out.get(k,(0,0)); out[k]=(sp+o,n)
            w+=30
    for sg in e['segments']:
        m=(sg['start']+sg['end'])/2; k=(int(m//30)*30,sg['speaker'])
        sp,n=out.get(k,(0,0)); out[k]=(sp,n+len(sg['text'].split()))
    return out
for th in (0.3,0.5,0.8):
  for corp in ['vox','summre']:
    a=ld(f'a20-{corp}.jsonl'); b=ld(f'none-{corp}.jsonl'); fl=fb=0; reqf=set(); trunc=set(); cellsn=0
    for i in a:
        r=reqs[i]; wa=len(a[i]['text'].split()); wb=len(b[i]['text'].split())
        if wb>=4 and wa<0.5*wb: trunc.add(i)
        ca=cells(a[i],r); cb=cells(b[i],r)
        for k,(sp,n) in ca.items():
            if sp<3: continue
            cellsn+=1
            if n/sp<th: fl+=1; reqf.add(i)
            if cb.get(k,(0,0))[1]/sp<th: fb+=1
    print(th,corp,'cells',cellsn,'flagged with words',fl,'same rule today',fb,'truncated caught',len(trunc&reqf),'/',len(trunc))
