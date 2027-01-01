"""What one reads in a live run and tcpWER does not show: English in a French meeting, words on a turn where nothing
was said, missing texts, and the punctuation.

  slips.py CORPUS LOGS [LOGS ...]

LOGS is a folder of live.cpp's logs, MEETING.jsonl; its final texts are read. Figures only.
  english     share of the turns with a text that hold a common English word French does not have: all, under 2 s,
              from 2 s on
  empty       turns without a text, and those among them where the reference has two words or more
  short       turns under 1 s: words written beyond those the reference has there, whoever says them, per 100 turns,
              and the turns with four words or more where the reference has one or none
  unknown     turns with the mark the tokenizer writes for a character it lacks
  punctuation of the turns of five words or more: ends with a mark, starts with a capital, commas per 100 words
"""

import json
import re
import sys
from pathlib import Path

ENGLISH = set("the and that this what you your yeah they with are was have just know it's i'm don't yes what's that's we thank".split())
WORD = re.compile(r"[a-zà-ÿœ]+(?:'[a-z]+)?")
NEAR = 0.3  # seconds around a short turn where the reference's words count as said in it


def words(text):
    return WORD.findall(text.lower().replace("’", "'"))


def share(part, whole):
    return round(100 * len(part) / max(1, len(whole)), 1)


corpus = Path(sys.argv[1])
for logs in map(Path, sys.argv[2:]):
    turns = []
    for log in sorted(logs.glob("*.jsonl")):
        said = [w for s in json.loads((corpus / log.stem / "reference.json").read_text())["segments"] for w in s["words"]]
        for line in log.read_text().splitlines():
            event = json.loads(line)
            if event["type"] != "final":
                continue
            a, b = event["start"] - NEAR, event["end"] + NEAR
            turns.append({"long": event["end"] - event["start"], "text": event["text"].strip(), "words": words(event["text"]),
                          "said": sum(1 for start, end, _ in said if a < (start + end) / 2 < b)})
    english = [t for t in turns if ENGLISH & set(t["words"])]
    written = [t for t in turns if t["words"]]
    brief, longer = [t for t in written if t["long"] < 2], [t for t in written if t["long"] >= 2]
    empty = [t for t in turns if not t["words"]]
    short = [t for t in turns if t["long"] < 1]
    read = [t for t in turns if len(t["words"]) >= 5]
    print(json.dumps({
        "run": logs.name, "turns": len(turns),
        "english": [share(english, written), share([t for t in english if t["long"] < 2], brief), share([t for t in english if t["long"] >= 2], longer)],
        "empty": [len(empty), len([t for t in empty if t["said"] >= 2])],
        "short": {"turns": len(short), "extra_per_100": round(100 * sum(max(0, len(t["words"]) - t["said"]) for t in short) / max(1, len(short))),
                  "sentences": len([t for t in short if len(t["words"]) >= 4 and t["said"] <= 1])},
        "unknown": len([t for t in turns if "⁇" in t["text"]]),
        "punctuation": {"ends": share([t for t in read if t["text"][-1] in ".?!…"], read), "capital": share([t for t in read if t["text"][0].isupper()], read),
                        "commas": round(100 * sum(t["text"].count(",") for t in read) / max(1, sum(len(t["words"]) for t in read)), 1)},
    }, ensure_ascii=False))
