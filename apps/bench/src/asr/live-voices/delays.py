"""What one sees of a live run (live.cpp): how long a word takes to the screen and to its final form, and what changes.

  delays.py LOG.jsonl OUT.json [REFERENCE.json] [--loop SECONDS]

Writes LOG's final texts to OUT as score.py reads them, and prints figures, never text. With REFERENCE (word times),
a delay runs from the end of a word as it was said, for the words found in the voice's final text; compute is in it.
--loop gives the length of a meeting played several times, and each pass's figures.

  screen   to the first text that shows the word, provisional or final
  final    to the turn's final text
  changed  of the words shown before the final text, each counted once when it first shows, those the final text has not
  gone     turns shown that never had a final text
"""

import bisect
import json
import re
import sys
from collections import Counter, defaultdict
from difflib import SequenceMatcher
from pathlib import Path

PAD = 0.15  # live.cpp pads a turn on both sides, as rival.ts


def words(text):
    return re.findall(r"[^\W_]+", text.lower())


def kept(a, b):
    """The places in `a` that `b` has too, with their place in it."""
    return {m.a + i: m.b + i for m in SequenceMatcher(None, a, b, autojunk=False).get_matching_blocks() for i in range(m.size)}


def spread(values):
    if not values:
        return None
    v = sorted(values)
    return {"median": round(v[len(v) // 2], 2), "p90": round(v[int(0.9 * len(v))], 2), "p99": round(v[int(0.99 * len(v))], 2),
            "worst": round(v[-1], 2), "n": len(v)}


def main():
    args = sys.argv[1:]
    loop = float(args.pop(args.index("--loop") + 1)) if "--loop" in args else None
    args = [a for a in args if a != "--loop"]
    events = [json.loads(line) for line in Path(args[0]).read_text().splitlines()]
    finals = [e for e in events if e["type"] == "final"]
    shown = defaultdict(list)
    for e in events:
        if e["type"] == "provisional":
            shown[e["turn"]].append(e)

    Path(args[1]).write_text(json.dumps({"segments": [
        {"speaker": str(e["speaker"]), "start": max(0, e["start"] - PAD), "end": e["end"] + PAD, "text": e["text"]} for e in finals]}))

    new = changed = 0
    for e in finals:
        last, before = words(e["text"]), []
        for p in shown[e["turn"]]:
            now = words(p["text"])
            fresh = set(range(len(now))) - set(kept(now, before))
            new += len(fresh)
            changed += len(fresh - set(kept(now, last)))
            before = now
    done = {e["turn"] for e in finals}
    out = {
        "turns": len(finals), "voices": len({e["speaker"] for e in finals}),
        "longest_turn": round(max(e["end"] - e["start"] for e in finals), 1),
        "shown_then_changed_percent": round(100 * changed / new, 1) if new else None,
        "turns_shown_then_gone": sum(t not in done for t in shown),
        "turns_that_changed_voice": sum(len({e["speaker"] for e in events if e.get("turn") == t}) > 1 for t in shown) if len(shown) < 5000 else None,
        "compute": {"final": spread([e["compute"] for e in finals]), "provisional": spread([p["compute"] for s in shown.values() for p in s])},
        "final_waits_in_queue": spread([e["at"] - e["asked"] - e["compute"] for e in finals]),
        "readings_per_turn": round(sum(map(len, shown.values())) / max(1, len(finals)), 1),
    }

    if len(args) > 2:
        reference = json.loads(Path(args[2]).read_text())["segments"]
        passes = range(int(max(e["end"] for e in finals) // loop) + 1) if loop else [0]
        # [start, end, word, speaker] as said, on the run's clock
        said = sorted((w[0] + k * (loop or 0), w[1] + k * (loop or 0), part, s["speaker"])
                      for k in passes for s in reference for w in s["words"] for part in words(w[2]))
        starts = [w[0] for w in said]
        near = lambda e, slack: said[bisect.bisect_left(starts, e["start"] - slack):bisect.bisect_right(starts, e["end"] + slack)]
        votes = defaultdict(Counter)
        for e in finals:
            votes[e["speaker"]].update(w[3] for w in near(e, 0))
        who = {voice: v.most_common(1)[0][0] for voice, v in votes.items() if v}
        screen, final, by_pass = [], [], defaultdict(lambda: ([], []))
        for e in finals:
            own = [w for w in near(e, 1) if w[3] == who.get(e["speaker"])]
            last = words(e["text"])
            first = {}
            for p in shown[e["turn"]]:
                for i in kept(last, words(p["text"])):
                    first.setdefault(i, p["at"])
            for i, j in kept(last, [w[2] for w in own]).items():
                end = own[j][1]
                a, b = first.get(i, e["at"]) - end, e["at"] - end
                screen.append(a)
                final.append(b)
                if loop:
                    by_pass[int(e["start"] // loop)][0].append(a)
                    by_pass[int(e["start"] // loop)][1].append(b)
        out["delay"] = {"screen": spread(screen), "final": spread(final)}
        if loop:
            out["passes"] = [{"screen": spread(a), "final": spread(b)} for _, (a, b) in sorted(by_pass.items())]
            out["voice_by_pass"] = {str(v): [Counter(w[3] for e in finals if e["speaker"] == v and int(e["start"] // loop) == k
                                                     for w in near(e, 0)).most_common(1)[0][0] if any(
                                                         e["speaker"] == v and int(e["start"] // loop) == k and near(e, 0) for e in finals) else None
                                             for k in passes] for v in sorted(votes)}
    end = events[-1]
    if end["type"] == "done":
        out["per_audio_second_percent"] = {k: round(100 * end[k] / end["audio"], 1) for k in ("diarizer_busy", "asr_busy", "cpu", "gpu")}
        out["cpu_w"] = round(end["cpu_j"] / end["audio"], 3) if "cpu_j" in end else None
        out["footprint_mb"] = [m["footprint_mb"] for m in events if m["type"] in ("minute", "done")]
        out["behind_worst"] = max(m["behind"] for m in events if m["type"] in ("minute", "done"))
    print(json.dumps(out))


if __name__ == "__main__":
    main()
