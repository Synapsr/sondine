"""identity.py RUN [BASE] : whether RUN's `end` messages are today's (BASE, default base), member for member, on every
request of both, apart from the time each took (wall_s, audio_s) and, when DROP_WORDS=1, the added `words` member."""
import json, os, sys
W = "/Volumes/T7/Mac-dev/tmp/dicow-names/runs"
run, base = sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else "base"
skip = {"wall_s", "audio_s"} | ({"words"} if os.environ.get("DROP_WORDS") == "1" else set())
same = differ = missing = 0
for corpus in ("summre", "vox", "trace"):
    def load(name):
        return {e["id"]: {k: v for k, v in e.items() if k not in skip} for e in map(json.loads, open(f"{W}/{name}-{corpus}.jsonl")) if e.get("type") == "end"}
    a, b = load(run), load(base)
    for i in b:
        if i not in a: missing += 1
        elif a[i] == b[i]: same += 1
        else: differ += 1; print("differs:", i, [k for k in b[i] if a[i].get(k) != b[i][k]])
print(f"{same} identical, {differ} different, {missing} missing")
