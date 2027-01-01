"""A radio show against its published transcript: plain word error rate, without voices or times.

  radio.py PAGE.html LOG [LOG ...]

PAGE is a show's page on librealire.org, LOG a live.cpp log of its sound; the final texts are read in the order they
start. Needs meeteval 0.4.3 and Node on the path. The transcript is written to be read (hesitations and repeats are
gone, notes are added), so the rate is higher than the engine's own: it ranks engines, no more. A show newer than the
models is one that none of them has learned. Figures only.
"""

import html
import json
import re
import sys
from pathlib import Path

import meeteval

from score import rates, seglst

FIRST, LAST = "Voix off : Libre à vous !", "Générique de fin"
SPEAKER = re.compile(r"^[A-ZÉ][^:.,!?]{1,40} : ")

page = re.sub(r"</(p|h\d|li|div)>|<br[^>]*>", "\n", Path(sys.argv[1]).read_text())
text = re.sub(r"[ \t\xa0]+", " ", html.unescape(re.sub(r"<[^>]+>", "", page)))
text = text[text.index(FIRST):text.index(LAST)]
said = [re.sub(r"\[[^\]]*\]", " ", SPEAKER.sub("", line.strip())) for line in text.splitlines()]


def whole(texts):
    """One entry for the whole show: the order of the words is all that counts."""
    words = " ".join(w["words"] for w in seglst([{"speaker": "0", "start": 0, "end": 1, "text": t} for t in texts], "show"))
    return meeteval.io.SegLST([{"session_id": "show", "speaker": "0", "start_time": 0, "end_time": 1, "words": words}])


reference = whole(said)
for log in map(Path, sys.argv[2:]):
    events = [json.loads(line) for line in log.read_text().splitlines()]
    finals = sorted((e for e in events if e["type"] == "final"), key=lambda e: e["start"])
    print(json.dumps({"run": log.parent.name, **rates(meeteval.wer.siso_word_error_rate(reference, whole([e["text"] for e in finals])))}))
