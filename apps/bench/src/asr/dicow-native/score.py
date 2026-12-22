"""Scores native DiCoW runs: tcpWER and cpWER, and what becomes of the words said over someone else.

  score.py CORPUS RUN DIAR LANGUAGE [--meetings A,B]   prints one JSON object

LANGUAGE  fr, en (contractions made alike on both sides) or en-plain (case and
        punctuation only)
CORPUS  a folder of meetings (reference.json with word times: SUMM-RE's, AMI's)
RUN     the worker's `end` messages, one MEETING.json each
DIAR    the diarizer's answers the run was given, one MEETING.json each

Needs meeteval 0.4.3 (and whisper-normalizer 1.1.1 for English), run with
Node on the path for French. Figures only: no text leaves this script. The
method is written in bench/results/dicow-interruptions-2026-12-22.md, before
the figures; `--self-test` checks it on an invented meeting.
"""

from __future__ import annotations

import bisect
import json
import re
import subprocess
import sys
from collections import Counter, defaultdict
from pathlib import Path

import meeteval
from meeteval.wer.wer.time_constrained import align

REPO = Path(__file__).resolve().parents[5]
COLLAR_S = 5.0  # as every tcpWER of the bench
OVER_SHARE = 0.5  # of a word's time, under someone else's words: said over them
GAP_S = 0.5  # silence that ends an intervention
VOICE_S = 1.0  # a word given to the wrong voice is found there within this
TURN_S = 0.25  # slack around a diarizer's turn


def normalizer(language: str):
    if language == "en-plain":
        return lambda texts: [re.sub(r"[^\w\s']", " ", t.lower().replace("\u2019", "'")).split() for t in texts]
    if language == "en":
        from whisper_normalizer.english import EnglishTextNormalizer

        # Whisper's own rules: every 's is "is", possessives too, as DiCoW writes them.
        normalize = EnglishTextNormalizer(compat="whisper")
        return lambda texts: [normalize(t.replace("\u2019", "'")).split() for t in texts]
    script = f"""
import {{ readFileSync }} from "node:fs";
import {{ allowExtensionlessTs }} from {json.dumps(str(REPO / "apps/bench/src/ts-resolve.ts"))};
allowExtensionlessTs();
const {{ frNormTokens }} = await import({json.dumps(str(REPO / "packages/core/src/text/fr-norm.ts"))});
process.stdout.write(JSON.stringify(JSON.parse(readFileSync(0, "utf8")).map((text) =>
  frNormTokens(text.replaceAll("_", " "), {{ language: "fr" }}).flatMap((t) => t.split(/['’]/u).filter((p) => p !== "")))));
"""

    def run(texts):
        done = subprocess.run(["node", "--input-type=module", "-e", script], input=json.dumps(texts).encode(), capture_output=True, check=True)
        return json.loads(done.stdout)

    return run


def tokens(words, normalize):
    """[start, end, voice, word] to one entry per normalized token, sharing the word's time."""
    out = []
    for (start, end, voice, _), parts in zip(words, normalize([w[3] for w in words])):
        for i, part in enumerate(parts):
            a = start + (end - start) * i / len(parts)
            out.append((a, max(start + (end - start) * (i + 1) / len(parts), a + 0.01), voice, part))
    return sorted(out, key=lambda t: (t[0], t[1]))


def hypothesis_words(end):
    """The worker's tokens, back in their segments: a segment's first word has no leading space."""
    out, k = [], -1
    for t in end["tokens"]:
        if not t["text"].startswith(" "):
            k += 1
        out.append((t["start"], t["end"], str(end["segments"][k]["speaker"]), t["text"].strip()))
    assert k == len(end["segments"]) - 1, "every segment has its words"
    return out


def seglst(items, session):
    return meeteval.io.SegLST(
        [{"session_id": session, "speaker": v, "start_time": a, "end_time": max(b, a + 0.01), "words": w} for a, b, v, w in items if w]
    )


def interventions(ref):
    """Each reference token's intervention length: its voice's words, no silence of GAP_S among them."""
    length = [0.0] * len(ref)
    by_voice = defaultdict(list)
    for i, t in enumerate(ref):
        by_voice[t[2]].append(i)
    count = Counter()
    for indices in by_voice.values():
        group = []
        for i in indices + [None]:
            if group and (i is None or ref[i][0] - max(ref[g][1] for g in group) >= GAP_S):
                span = max(ref[g][1] for g in group) - ref[group[0]][0]
                count[bucket(span)] += 1
                for g in group:
                    length[g] = span
                group = []
            if i is not None:
                group.append(i)
    return length, count


def bucket(seconds):
    return "under_1s" if seconds < 1 else "1_to_2s" if seconds < 2 else "over_2s"


def said_over(ref, spans):
    """Whether each token is said over someone: another voice's words cover OVER_SHARE of its time."""
    out = []
    for a, b, voice, _ in ref:
        cuts = sorted((max(a, x), min(b, y)) for other, list_ in spans.items() if other != voice for x, y in near(list_, a, b))
        covered, at = 0.0, a
        for x, y in cuts:
            if y > at:
                covered += y - max(x, at)
                at = y
        out.append(covered >= OVER_SHARE * (b - a))
    return out


def near(spans, a, b):
    """The spans of a list sorted by start that touch [a, b]; none is longer than 60 s."""
    i = bisect.bisect_left(spans, (a - 60.0, 0.0))
    while i < len(spans) and spans[i][0] < b:
        if spans[i][1] > a:
            yield spans[i]
        i += 1


def judge(ref, hyp, voices, turns):
    """One verdict per reference token, and the invented words."""
    verdict = [None] * len(ref)
    free = []  # hypothesis tokens their own voice did not need
    for ref_voice in sorted({t[2] for t in ref}):
        r = [i for i, t in enumerate(ref) if t[2] == ref_voice]
        # In the order align sorts them, by their middle, so its indices are ours.
        h = sorted((i for i, t in enumerate(hyp) if t[2] == voices.get(ref_voice)), key=lambda i: hyp[i][0] + hyp[i][1])
        if not h:
            for i in r:
                verdict[i] = "missed"
            continue
        pairs = align(
            seglst([ref[i] for i in r], "m"),
            seglst([hyp[i] for i in h], "m"),
            collar=COLLAR_S,
            style="index",
            reference_pseudo_word_level_timing="none",
            hypothesis_pseudo_word_level_timing="character_based_points",
            reference_sort="word",
            hypothesis_sort="word",
        )
        for x, y in pairs:
            if x is None:
                free.append(h[y])
            elif y is None:
                verdict[r[x]] = "missed"
            elif ref[r[x]][3] == hyp[h[y]][3]:
                verdict[r[x]] = "found"
            else:
                verdict[r[x]] = "changed"
    given = {v for v in voices.values() if v is not None}
    free += [i for i, t in enumerate(hyp) if t[2] not in given]
    # The same word, at the same moment, in another voice: the nearest first, each once.
    middle = lambda t: 0.5 * (t[0] + t[1])
    by_word = defaultdict(list)
    for i in free:
        by_word[hyp[i][3]].append(i)
    close = sorted(
        (abs(middle(ref[i]) - middle(hyp[j])), i, j)
        for i, v in enumerate(verdict)
        if v in ("missed", "changed")
        for j in by_word.get(ref[i][3], [])
        if hyp[j][2] != voices.get(ref[i][2]) and abs(middle(ref[i]) - middle(hyp[j])) <= VOICE_S
    )
    used = set()
    for _, i, j in close:
        if verdict[i] != "wrong_voice" and j not in used:
            verdict[i] = "wrong_voice"
            used.add(j)
    invented = [j for j in free if j not in used]
    # What the diarizer said at each word's middle.
    heard = []
    for t in ref:
        m = middle(t)
        there = {v for v, list_ in turns.items() for a, b in near(list_, m - TURN_S, m + TURN_S)}
        heard.append("own_turn" if voices.get(t[2]) in there else "other_turn" if there else "no_turn")
    return verdict, heard, invented


def share(counter, key):
    total = sum(counter.values())
    return round(100 * counter[key] / total, 2) if total else None


def table(rows):
    """Verdicts of a group of words, in per cent of them, and the diarizer's part of what is lost."""
    verdicts = Counter(v for v, _ in rows)
    lost = Counter(h for v, h in rows if v in ("missed", "wrong_voice"))
    n = len(rows)
    return {
        "words": n,
        "found": share(verdicts, "found"),
        "missed": share(verdicts, "missed"),
        "changed": share(verdicts, "changed"),
        "wrong_voice": share(verdicts, "wrong_voice"),
        "own_turn": round(100 * sum(h == "own_turn" for _, h in rows) / n, 2) if n else None,
        "found_with_own_turn": share(Counter(v for v, h in rows if h == "own_turn"), "found"),
        "lost_without_own_turn": round(100 * (lost["other_turn"] + lost["no_turn"]) / sum(lost.values()), 2) if lost else None,
        "missed_no_turn_at_all": round(100 * sum(v == "missed" and h == "no_turn" for v, h in rows) / n, 2) if n else None,
    }


def score(corpus, run, diar, language, meetings):
    normalize = normalizer(language)
    per, tcp_all, cp_all, rows, spoken = {}, {}, {}, [], Counter()
    invented = Counter()
    for m in meetings:
        reference = json.loads((corpus / m / "reference.json").read_text())
        end = json.loads((run / f"{m}.json").read_text())
        segments = [(s["start"], s["end"], str(s["speaker"]), s["text"]) for s in reference["segments"]]
        ref_seg = seglst([(a, b, v, " ".join(p)) for (a, b, v, _), p in zip(segments, normalize([s[3] for s in segments]))], m)
        heard = [(s["start"], s["end"], str(s["speaker"]), s["text"]) for s in end["segments"]]
        hyp_seg = seglst([(a, b, v, " ".join(p)) for (a, b, v, _), p in zip(heard, normalize([s[3] for s in heard]))], m)
        tcp_all |= (tcp := meeteval.wer.tcpwer(ref_seg, hyp_seg, collar=COLLAR_S))
        cp_all |= (cp := meeteval.wer.cpwer(ref_seg, hyp_seg))
        voices = {r: h for r, h in tcp[m].assignment if r is not None}
        words = [(w[0], w[1], str(s["speaker"]), w[2]) for s in reference["segments"] for w in s["words"]]
        ref, hyp = tokens(words, normalize), tokens(hypothesis_words(end), normalize)
        spans = defaultdict(list)
        for a, b, v, _ in sorted(words):
            spans[v].append((a, b))
        turns = defaultdict(list)
        for s in sorted(json.loads((diar / f"{m}.json").read_text())["segments"], key=lambda s: s["start"]):
            turns[s["speaker"]].append((s["start"], s["end"]))
        # The worker numbers voices by first appearance, ties by the diarizer's number.
        order = sorted(turns, key=lambda v: (turns[v][0][0], v))
        turns = {str(k): turns[v] for k, v in enumerate(order)}
        verdict, where, extra = judge(ref, hyp, voices, turns)
        over, (length, count) = said_over(ref, spans), interventions(ref)
        spoken += count
        rows += [(v, h, o, bucket(l)) for v, h, o, l in zip(verdict, where, over, length)]
        hyp_spans = defaultdict(list)
        for t in hyp:
            hyp_spans[t[2]].append((t[0], t[1]))
        hyp_over = said_over([hyp[j] for j in extra], {k: v for k, v in hyp_spans.items()})
        invented += Counter("over" if o else "alone" for o in hyp_over)
        per[m] = {
            "words": tcp[m].length,
            "tcpwer": round(100 * tcp[m].error_rate, 2),
            "cpwer": round(100 * cp[m].error_rate, 2),
            "voices": f"{len({h[2] for h in heard})}/{len({s[2] for s in segments})}",
        }
    tcp, cp = meeteval.wer.combine_error_rates(tcp_all), meeteval.wer.combine_error_rates(cp_all)
    pick = lambda test: table([(v, h) for v, h, o, l in rows if test(o, l)])
    buckets = ("under_1s", "1_to_2s", "over_2s")
    return {
        "words": tcp.length,
        "tcpwer": round(100 * tcp.error_rate, 2),
        "tcpwer_ins_del_sub": [round(100 * x / tcp.length, 2) for x in (tcp.insertions, tcp.deletions, tcp.substitutions)],
        "cpwer": round(100 * cp.error_rate, 2),
        "all": pick(lambda o, l: True),
        "alone": pick(lambda o, l: not o),
        "over": pick(lambda o, l: o),
        "interventions": {b: spoken[b] for b in buckets},
        **{b: pick(lambda o, l: l == b) for b in buckets},
        **{f"{b}_{'over' if s else 'alone'}": pick(lambda o, l: l == b and o == s) for b in buckets[:2] for s in (False, True)},
        "invented_per_100_words": {k: round(100 * invented[k] / len(rows), 2) for k in ("alone", "over")},
        "meetings": per,
    }


def self_test():
    # Voice A speaks 0..4 s; B says "yes" over A (found), "right" over A (given to
    # A), "no" alone (missed, no turn); A's third word is changed; one invented word.
    ref = [(0, 1, "A", "one"), (1, 2, "A", "two"), (2, 3, "A", "three"), (3, 4, "A", "four"), (1.2, 1.6, "B", "yes"), (3.2, 3.6, "B", "right"), (9, 9.4, "B", "no")]
    hyp = [(0, 1, "0", "one"), (1, 2, "0", "two"), (2, 3, "0", "tree"), (3, 4, "0", "four"), (3.2, 3.6, "0", "right"), (1.2, 1.6, "1", "yes"), (20, 20.5, "1", "well")]
    ref.sort(), hyp.sort()
    spans = defaultdict(list)
    for a, b, v, _ in ref:
        spans[v].append((a, b))
    verdict, where, extra = judge(ref, hyp, {"A": "0", "B": "1"}, {"0": [(0, 4)], "1": [(1.1, 1.7)]})
    got = {t[3]: (v, h, o) for t, v, h, o in zip(ref, verdict, where, said_over(ref, spans))}
    assert got == {
        "one": ("found", "own_turn", False),
        "two": ("found", "own_turn", False),
        "three": ("changed", "own_turn", False),
        "four": ("found", "own_turn", False),
        "yes": ("found", "own_turn", True),
        "right": ("wrong_voice", "other_turn", True),
        "no": ("missed", "no_turn", False),
    }, got
    assert [hyp[j][3] for j in extra] == ["well"], extra
    assert interventions(ref)[1] == Counter({"under_1s": 3, "over_2s": 1})
    left, right = normalizer("en")(["Isn\u2019t it Paul's signature?", "is not it paul is signature"])
    assert left == right, (left, right)
    plain = normalizer("en-plain")(["Isn\u2019t it, Paul's?"])
    assert plain == [["isn't", "it", "paul's"]], plain
    print("score.py: ok")


if __name__ == "__main__":
    if sys.argv[1:] == ["--self-test"]:
        self_test()
    else:
        corpus, run, diar, language = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3]), sys.argv[4]
        chosen = sys.argv[6].split(",") if len(sys.argv) > 6 else sorted(p.parent.name for p in corpus.glob("*/reference.json"))
        print(json.dumps(score(corpus, run, diar, language, chosen), indent=2))
