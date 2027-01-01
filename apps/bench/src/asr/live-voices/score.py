"""Scores live-voices runs as `asr meetings` does: tcpWER (5 s collar) and cpWER, one entry per segment.

  score.py CORPUS RUN [MEETING ...]

RUN holds one MEETING.json each, {"segments": [{"speaker", "start", "end", "text"}]}, or with "words" of the same
shape ("word" for "text"), which are then scored one by one: Trelis's own turns join a voice's text over a minute and
more, and tcpWER, which spreads a segment's words evenly over it, would count its real words as misplaced. Needs meeteval 0.4.3 and
Node on the path (the French normalization is packages/core's). Figures only: no text leaves this script.
"""

import json
import subprocess
import sys
from pathlib import Path

import meeteval

REPO = Path(__file__).resolve().parents[5]
SCRIPT = f"""
import {{ readFileSync }} from "node:fs";
import {{ allowExtensionlessTs }} from {json.dumps(str(REPO / "apps/bench/src/ts-resolve.ts"))};
allowExtensionlessTs();
const {{ frNormTokens }} = await import({json.dumps(str(REPO / "packages/core/src/text/fr-norm.ts"))});
process.stdout.write(JSON.stringify(JSON.parse(readFileSync(0, "utf8")).map((text) =>
  frNormTokens(text.replaceAll("_", " "), {{ language: "fr" }}).flatMap((t) => t.split(/['’]/u).filter((p) => p !== "")).join(" "))));
"""


def seglst(segments, session):
    done = subprocess.run(
        ["node", "--input-type=module", "-e", SCRIPT],
        input=json.dumps([s["text"] for s in segments]).encode(), capture_output=True, check=True,
    )
    return meeteval.io.SegLST([
        {"session_id": session, "speaker": str(s["speaker"]), "start_time": s["start"],
         "end_time": max(s["end"], s["start"] + 0.01), "words": words}
        for s, words in zip(segments, json.loads(done.stdout)) if words
    ])


def rates(result):
    n = result.length
    parts = [round(100 * x / n, 1) for x in (result.insertions, result.deletions, result.substitutions)]
    return {"rate": round(100 * result.error_rate, 2), "ins_del_sub": parts, "words": n}


def hypothesis(file: Path):
    run = json.loads(file.read_text())
    return [{**w, "text": w["word"]} for w in run["words"]] if "words" in run else run["segments"]


def score(corpus: Path, run: Path, meetings: list[str]):
    tcp, cp, per = {}, {}, {}
    for m in meetings:
        ref = json.loads((corpus / m / "reference.json").read_text())["segments"]
        hyp = hypothesis(run / f"{m}.json")
        r, h = seglst(ref, m), seglst(hyp, m)
        tcp |= (t := meeteval.wer.tcpwer(r, h, collar=5))
        cp |= (c := meeteval.wer.cpwer(r, h))
        per[m] = {"tcpwer": rates(t[m]), "cpwer": rates(c[m])["rate"],
                  "voices": [len({s["speaker"] for s in hyp}), len({s["speaker"] for s in ref})]}
    total = {"tcpwer": rates(meeteval.wer.combine_error_rates(tcp)), "cpwer": rates(meeteval.wer.combine_error_rates(cp))["rate"]}
    return {"run": run.name, "total": total, "meetings": per}


if __name__ == "__main__":
    corpus, run = Path(sys.argv[1]), Path(sys.argv[2])
    chosen = sys.argv[3:] or sorted(p.stem for p in run.glob("*.json") if (corpus / p.stem).is_dir())
    print(json.dumps(score(corpus, run, chosen)))
