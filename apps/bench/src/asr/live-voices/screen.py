"""How long after it is said a word is on screen, in the whole app (apps/desktop/scripts/ux/live-voices.ts).

  screen.py RUN REFERENCE.json [SPEAKER]      one person's words only

RUN holds screen.jsonl, each change of the live text, and text.json. A word of the reference (its time known) counts
from its end to the first look that shows it among the words said around it, for those ever shown. Figures only.

  screen  shown, as a sentence being said or a written one
  voice   shown under a voice's name
  final   in a written sentence
"""

import json
import re
import sys
from difflib import SequenceMatcher
from pathlib import Path

LOOK_BACK = 45  # seconds: what is still on screen and may be said anew
SHORTEST = 2  # words in a row: one alone matches anything


def words(text):
    return re.findall(r"[^\W_]+", text.lower())


def spread(values):
    v = sorted(values)
    return {"median": round(v[len(v) // 2], 2), "p90": round(v[int(0.9 * len(v))], 2), "worst": round(v[-1], 2), "n": len(v)} if v else None


def main():
    run, reference = Path(sys.argv[1]), json.loads(Path(sys.argv[2]).read_text())["segments"]
    started = json.loads((run / "text.json").read_text())["startedAt"]
    looks = [json.loads(line) for line in (run / "screen.jsonl").read_text().splitlines()]
    last = (looks[-1]["at"] - started) / 1000
    said = sorted((w[1], part, s["speaker"]) for s in reference for w in s["words"] if w[1] < last - 15 for part in words(w[2]))
    first = {"screen": {}, "voice": {}, "final": {}}
    for look in looks:
        at = (look["at"] - started) / 1000
        near = [i for i, (end, _, _) in enumerate(said) if at - LOOK_BACK < end < at]
        shown = [(w, name, written) for name, text, saying in look["turns"] for part, written in ((text, True), (saying, False)) for w in words(part)]
        matcher = SequenceMatcher(None, [said[i][1] for i in near], [w for w, _, _ in shown], autojunk=False)
        for block in matcher.get_matching_blocks():
            if block.size < SHORTEST:
                continue
            for k in range(block.size):
                i, (_, name, written) = near[block.a + k], shown[block.b + k]
                first["screen"].setdefault(i, at)
                if name is not None:
                    first["voice"].setdefault(i, at)
                if written:
                    first["final"].setdefault(i, at)
    of = {i for i, (_, _, speaker) in enumerate(said) if len(sys.argv) < 4 or speaker == sys.argv[3]}
    print(json.dumps({"words": len(of), **{k: spread([at - said[i][0] for i, at in v.items() if i in of]) for k, v in first.items()}}))


if __name__ == "__main__":
    main()
