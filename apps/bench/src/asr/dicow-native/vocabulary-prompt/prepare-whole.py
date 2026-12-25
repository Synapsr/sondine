"""prepare-whole.py : 4 SUMM-RE test meetings whole (007a_ECRH, 012c_EBPZ, 013c_EAPD, 024c_EBPH), the diarizer's turns
as the app gets them, as jobs without words, with the fixed French list's first 20 words not in the meeting's reference
(`a`), and with those 20 reversed (`b`)."""
import json, os, re
ROOT = os.environ["DICOW_BENCH_ROOT"]; V = f"{ROOT}/dicow-vocab"; S = f"{ROOT}/dicow-bench2"
MEETINGS = ["007a_ECRH", "012c_EBPZ", "013c_EAPD", "024c_EBPH"]
fixed = json.load(open(f"{V}/lists.json"))["fixed"]["fr"]
toks = lambda t: set(re.findall(r"[\w'-]+", t.lower()))
jobs = {k: open(f"{V}/jobs/whole-{k}.jsonl", "w") for k in ("none", "a", "b")}
for m in MEETINGS:
    ref = json.load(open(f"{S}/corpora/summre-test/{m}/reference.json"))
    said = set().union(*(toks(s["text"]) for s in ref["segments"]))
    words = [w for w in fixed if w.lower() not in said][:20]
    turns = [[int(s["speaker"]), round(s["start"], 3), round(s["end"], 3)] for s in json.load(open(f"{S}/diar/{m}.json"))["segments"] if s["end"] > s["start"]]
    j = {"id": f"whole:{m}", "pcm": f"{S}/corpora/summre-test/{m}/mix.pcm", "turns": turns}
    jobs["none"].write(json.dumps(j) + "\n")
    jobs["a"].write(json.dumps(dict(j, words=words), ensure_ascii=False) + "\n")
    jobs["b"].write(json.dumps(dict(j, words=words[::-1]), ensure_ascii=False) + "\n")
    print(m, len(turns), "turns", words[:5])
