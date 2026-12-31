"""What tcpWER hides between two live runs: how long a word waits for its final text, and the words said over someone.

  compare.py CORPUS VOICES RUN [MEETING ...]

VOICES is the live diarizer's turns (rival.ts, voices-low_latency). A run with "words" (reference.py) has its waits in
its own log; one with "segments" (rival.ts, turns) has them deduced here: a turn's text can be asked for once the
diarizer, which steps by 0.72 s and hears 0.32 s ahead, has given 0.5 s without that voice. Compute time is not
counted in either. The words said over someone are dicow-native/score.py's, whose shape is made here, a word's time
spread over its segment by length where the engine gives none. Figures only.
"""

import importlib.util
import json
import math
import sys
import tempfile
from pathlib import Path

PAD = 0.15  # rival.ts pads a turn on both sides

here = Path(__file__).resolve()
spec = importlib.util.spec_from_file_location("native_score", here.parents[1] / "dicow-native" / "score.py")
native = importlib.util.module_from_spec(spec)
spec.loader.exec_module(native)


def words_of(segment):
    parts = segment["text"].split()
    if not parts:
        return []
    size, at, out = sum(map(len, parts)), 0, []
    a, long = segment["start"], segment["end"] - segment["start"]
    for w in parts:
        out.append({"start": a + long * at / size, "end": a + long * (at + len(w)) / size, "word": w})
        at += len(w)
    return out


def main():
    corpus, voices, run = map(Path, sys.argv[1:4])
    meetings = sys.argv[4:] or sorted(p.stem for p in run.glob("*.json"))
    waits = []
    with tempfile.TemporaryDirectory() as temporary:
        for m in meetings:
            given = json.loads((run / f"{m}.json").read_text())
            if "words" in given:
                segments = [{**w, "text": w["word"], "words": [w]} for w in given["words"]]
            else:
                segments = [{**s, "words": words_of(s)} for s in given["segments"] if s["text"].strip()]
                for s in segments:
                    known = math.ceil((s["end"] - PAD + 0.5) / 0.72) * 0.72 + 0.32
                    waits += [known - min(w["end"], s["end"] - PAD) for w in s["words"]]
            tokens = [{"start": w["start"], "end": w["end"], "text": ("" if i == 0 else " ") + w["word"]}
                      for s in segments for i, w in enumerate(s["words"])]
            (Path(temporary) / f"{m}.json").write_text(json.dumps({"segments": segments, "tokens": tokens}))
        result = native.score(corpus, Path(temporary), voices, "fr", meetings)
    waits.sort()
    print(json.dumps({
        "run": run.name, "tcpwer": result["tcpwer"], "cpwer": result["cpwer"],
        "wait_s": [round(waits[int(q * len(waits))], 1) for q in (0.5, 0.9)] if waits else None,
        **{k: {x: result[k][x] for x in ("words", "found", "missed", "changed", "wrong_voice")} for k in ("alone", "over")},
        "invented_per_100_words": result["invented_per_100_words"],
    }))


if __name__ == "__main__":
    main()
