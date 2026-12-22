"""Scores how readable DiCoW's text is, beside its words (bench/results/dicow-readable-2026-12-22.md).

  score-readable.py CLIPS RUN [--base RUN0]   prints one JSON object, per language
  score-readable.py --self-test

CLIPS  a folder of clips (prepare-readable.py)
RUN    the worker's `end` messages, one <clip>.json each
RUN0   another run of the same clips: how far RUN's words and times are from it

Needs meeteval 0.4.3, whisper-normalizer 1.1.1 and num2words 0.5.14. Figures
only: no text leaves this script.
"""

from __future__ import annotations

import argparse
import json
import re
import statistics
import unicodedata
import zlib
from collections import Counter, defaultdict
from pathlib import Path

import kaldialign
import meeteval
from num2words import num2words
from whisper_normalizer.english import EnglishTextNormalizer

COLLAR_S = 5.0  # as every tcpWER of the bench
EPS = "<eps>"
MARKS = {",": "comma", ";": "comma", ":": "comma", ".": "period", "!": "period", "…": "period", "?": "question"}
CLASSES = ("comma", "period", "question")
# « 's » after these is a contraction; after any other word, a possessive.
NOT_POSSESSIVE = {"it", "that", "he", "she", "there", "here", "what", "who", "where", "how", "when", "let", "everything", "everyone", "something", "one"}
_english = EnglishTextNormalizer(compat="whisper")


def tokens_of(word: str, language: str) -> list[str]:
    """One written word's tokens: case, punctuation, contractions and figures made alike."""
    word = word.replace("\u2019", "'")
    word = re.sub(r"\d+", lambda m: " " + num2words(int(m[0]), lang=language) + " ", word) if re.search(r"\d", word) else word
    if language == "en":
        # Whisper's rules: « isn't » is « is not », every « 's » is « is », on both sides.
        return _english(word).split()
    word = unicodedata.normalize("NFKC", word).lower()
    return [t for t in re.split(r"[^\w]+", word) if t]


def written(text: str, language: str) -> list[dict]:
    """The words of a text: tokens, the mark after each, whether it starts with a capital."""
    # A mark glued to the next word (« Marie.Est ») still ends its own word.
    text = re.sub(r"(?<=[^\W\d_])([.,?!;:…])(?=[^\W\d_]{2})", r"\1 ", text)
    out = []
    for raw in text.split():
        tokens = tokens_of(raw, language)
        tail = re.search(r"[^\w]*$", raw)[0]
        mark = next((MARKS[c] for c in reversed(tail) if c in MARKS), None)
        if "?" in tail:
            mark = "question"
        if not tokens:
            # A mark written apart (« lundi ? »), or a dropped filler: the word before keeps its mark.
            if out and mark and not re.search(r"\w", raw):
                out[-1]["mark"] = mark
            continue
        first = next((c for c in raw if c.isalpha()), "")
        out.append({"tokens": tokens, "mark": mark, "cap": first.isupper(), "cased": first.lower() != first.upper(), "raw": raw})
    return out


def flat(words: list[dict]) -> list[tuple[str, int, bool, bool]]:
    """(token, its word, first of it, last of it)."""
    return [(t, i, k == 0, k == len(w["tokens"]) - 1) for i, w in enumerate(words) for k, t in enumerate(w["tokens"])]


def pairs(ref: list[tuple], hyp: list[tuple]):
    r = h = 0
    for a, b in kaldialign.align([t[0] for t in ref], [t[0] for t in hyp], EPS):
        yield (ref[r] if a != EPS else None), (hyp[h] if b != EPS else None)
        r += a != EPS
        h += b != EPS


def bare(text: str) -> bool:
    """No capital and no mark at all."""
    return not any(c.isupper() for c in text) and not re.search(r"[.,?!;:…¿¡]", text)


def loops(text: str) -> bool:
    """The guard's own test, on a segment's text, or five times the same words in a row."""
    data = text.encode()
    return (len(data) > 80 and len(data) / len(zlib.compress(data)) > 2.4) or bool(re.search(r"\b(\w[\w' ]*?)(?:\W+\1\b){4}", text, re.I))


def paired(clip: dict, end: dict) -> list[tuple[str, str]]:
    """Each reference voice with the transcript's voice tcpWER gives it."""
    if all(isinstance(s["speaker"], int) for s in clip["segments"]):
        voices = {str(s["speaker"]) for s in clip["segments"]} | {str(s["speaker"]) for s in end["segments"]}
        return [(v, v) for v in sorted(voices)]
    return list(tcp(clip, end).assignment)


def seglst(segments, language):
    rows = []
    for s in segments:
        words = [t for w in written(s["text"], language) for t in w["tokens"]]
        if words:
            rows.append({"session_id": "x", "speaker": str(s["speaker"]), "start_time": s["start"], "end_time": max(s["end"], s["start"] + 0.01), "words": " ".join(words)})
    return meeteval.io.SegLST(rows)


def tcp(clip, end):
    result = meeteval.wer.tcpwer(seglst(clip["segments"], clip["lang"]), seglst(end["segments"], clip["lang"]), collar=COLLAR_S)
    return result["x"]


def text_of(segments, voice):
    return " ".join(s["text"] for s in sorted(segments, key=lambda s: s["start"]) if str(s["speaker"]) == voice)


def score_clip(clip: dict, end: dict, c: Counter) -> None:
    language = clip["lang"]
    t = tcp(clip, end)
    c["tcp_errors"] += t.errors
    c["tcp_words"] += t.length
    c["guard_retried"] += end.get("guard", {}).get("retried", 0)
    c["guard_cut"] += end.get("guard", {}).get("cut", 0)
    for s in end["segments"]:
        c["loops"] += loops(s["text"])
        c["glued"] += len(re.findall(r"[^\W\d_]{2}[.,?!;:…][^\W\d_]{2}", s["text"]))
        n = len(s["text"].split())
        if n >= 3:
            c["segments"] += 1
            c["bare_segments"] += bare(s["text"])
    for rv, hv in paired(clip, end):
        ref, hyp = (written(text_of(x["segments"], v), language) if v is not None else [] for x, v in ((clip, rv), (end, hv)))
        kept: dict[int, set] = defaultdict(set)
        for a, b in pairs(flat(ref), flat(hyp)):
            if a is None or b is None or a[0] != b[0]:
                c["wer_errors"] += 1
                c["deleted"] += b is None
                c["inserted"] += a is None
            if a is None:
                continue
            c["ref_tokens"] += 1
            if b is None or a[0] != b[0]:
                continue
            c["matched"] += 1
            kept[a[1]].add(b[1])
            rw, hw = ref[a[1]], hyp[b[1]]
            if a[2] and b[2] and rw["cased"]:
                c["cap_" + ("tp" if rw["cap"] and hw["cap"] else "fn" if rw["cap"] else "fp" if hw["cap"] else "tn")] += 1
            if a[3] and b[3]:
                c["ends"] += 1
                # A sentence closed where the reference goes on: worse to read than a missing mark.
                if hw["mark"] in ("period", "question") and rw["mark"] in (None, "comma"):
                    c["cut"] += 1
                    c["cut_bare"] += rw["mark"] is None
                c["comma_stray"] += hw["mark"] == "comma" and rw["mark"] is None
                for k in CLASSES:
                    in_ref, in_hyp = rw["mark"] == k, hw["mark"] == k
                    if in_ref or in_hyp:
                        c[f"{k}_" + ("tp" if in_ref and in_hyp else "fn" if in_ref else "fp")] += 1
        if language == "en":
            # A reference word with an apostrophe, all its tokens found: written so, or taken apart.
            for i, w in enumerate(ref):
                core = re.sub(r"^\W+|\W+$", "", w["raw"].replace("\u2019", "'")).lower()
                match = re.fullmatch(r"(\w+)'(\w+)", core)
                if not match or len(w["tokens"]) < 2:
                    continue
                kind = "possessive" if match[2] == "s" and match[1] not in NOT_POSSESSIVE else "contraction"
                found = kept.get(i, set())
                if sum(1 for h in found for _ in hyp[h]["tokens"]) < len(w["tokens"]):
                    continue
                c[f"{kind}_seen"] += 1
                c[f"{kind}_apart"] += len(found) > 1


def f1(c: Counter, k: str) -> dict:
    tp, fp, fn = c[f"{k}_tp"], c[f"{k}_fp"], c[f"{k}_fn"]
    return {"p": pct(tp, tp + fp), "r": pct(tp, tp + fn), "f1": pct(2 * tp, 2 * tp + fp + fn), "n": tp + fn}


def pct(a: float, b: float) -> float | None:
    return round(100 * a / b, 2) if b else None


def summary(c: Counter) -> dict:
    out = {
        "wer": pct(c["wer_errors"], c["ref_tokens"]),
        "words_right": pct(c["matched"], c["ref_tokens"]),
        "deleted": pct(c["deleted"], c["ref_tokens"]),
        "inserted": pct(c["inserted"], c["ref_tokens"]),
        "tcpwer": pct(c["tcp_errors"], c["tcp_words"]),
        "ref_tokens": c["ref_tokens"],
        "bare": pct(c["bare_segments"], c["segments"]),
        "segments": c["segments"],
        "capitals": f1(c, "cap"),
        **{k: f1(c, k) for k in CLASSES},
        # For 1,000 words found: a sentence closed where the reference goes on (of which with no
        # mark at all there), a comma where it has nothing.
        "misplaced": {k: round(1000 * c[k] / c["ends"], 1) if c["ends"] else None for k in ("cut", "cut_bare", "comma_stray")},
        "loops": c["loops"],
        "guard": {"retried": c["guard_retried"], "cut": c["guard_cut"]},
        "glued": c["glued"],
    }
    for kind in ("contraction", "possessive"):
        if c[f"{kind}_seen"]:
            out[f"{kind}s_apart"] = {"pct": pct(c[f"{kind}_apart"], c[f"{kind}_seen"]), "n": c[f"{kind}_seen"]}
    return out


def timed(end: dict, language: str) -> dict[str, list[tuple[str, float, float]]]:
    """Each voice's tokens with their times: a segment's first word has no leading space."""
    out, k = defaultdict(list), -1
    for t in end["tokens"]:
        k += not t["text"].startswith(" ")
        for token in tokens_of(t["text"].strip(), language):
            out[str(end["segments"][k]["speaker"])].append((token, t["start"], t["end"]))
    return out


def moved(base: dict, end: dict, language: str, into: list[float]) -> tuple[int, int]:
    """The middles of the words both runs have, how far apart; and how many words differ, of how many."""
    a, b = timed(base, language), timed(end, language)
    differ = total = 0
    for voice in a.keys() | b.keys():
        for x, y in pairs(a[voice], b[voice]):
            total += x is not None
            if x is None or y is None or x[0] != y[0]:
                differ += 1
            else:
                into.append(abs((y[1] + y[2]) - (x[1] + x[2])) / 2)
    return differ, total


def score(clips: Path, run: Path, base: Path | None) -> dict:
    by_language: dict[str, Counter] = defaultdict(Counter)
    times: dict[str, list[float]] = defaultdict(list)
    for path in sorted(clips.glob("*.json")):
        if not (run / path.name).exists():
            continue
        clip, end = json.loads(path.read_text()), json.loads((run / path.name).read_text())
        c = by_language[clip["lang"]]
        c["clips"] += 1
        score_clip(clip, end, c)
        if base:
            differ, total = moved(json.loads((base / path.name).read_text()), end, clip["lang"], times[clip["lang"]])
            c["differ"] += differ
            c["base_tokens"] += total
    out = {}
    for language, c in by_language.items():
        out[language] = {"clips": c["clips"], **summary(c)}
        if base and times[language]:
            t = sorted(times[language])
            out[language]["against_base"] = {
                "words_differ": pct(c["differ"], c["base_tokens"]),
                "median_ms": round(statistics.median(t) * 1000),
                "p95_ms": round(t[int(0.95 * (len(t) - 1))] * 1000),
                "over_250ms": pct(sum(x > 0.25 for x in t), len(t)),
            }
    return out


def self_test() -> None:
    def one(ref, hyp, lang="en"):
        c = Counter()
        segment = lambda text: [{"speaker": 0, "start": 0.0, "end": 5.0, "text": text}]
        score_clip({"lang": lang, "segments": segment(ref)}, {"segments": segment(hyp)}, c)
        return summary(c)

    s = one("Sure, but it isn't Paul's. Is it?", "sure but it is not paul is is it")
    assert s["wer"] == 0 and s["bare"] == 100 and s["contractions_apart"]["pct"] == 100 and s["possessives_apart"]["pct"] == 100, s
    assert s["capitals"]["r"] == 0 and s["capitals"]["n"] == 3 and s["period"]["n"] == 1 and s["question"]["n"] == 1 and s["comma"]["n"] == 1, s
    s = one("Sure, but it isn't Paul's. Is it?", "Sure, but it isn't Paul's. Is it?")
    assert s["bare"] == 0 and s["contractions_apart"]["pct"] == 0 and s["capitals"]["f1"] == s["period"]["f1"] == s["question"]["f1"] == 100, s
    s = one("Bonjour Marie. Est-ce prêt pour lundi ?", "Bonjour Marie.Est ce prêt pour mardi ?", "fr")
    assert s["glued"] == 1 and s["period"]["f1"] == 100 and s["question"]["n"] == 0 and s["wer"] == pct(1, 7), s
    s = one("I went home. Then we ate", "I went. Home then, we ate")
    assert s["misplaced"] == {"cut": round(1000 / 6, 1), "cut_bare": round(1000 / 6, 1), "comma_stray": round(1000 / 6, 1)}, s
    assert one("Trois chats.", "3 chats", "fr")["wer"] == 0
    assert loops("oui oui oui oui oui oui") and not loops("oui, oui, je crois que oui")
    print("ok")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("clips", type=Path, nargs="?")
    parser.add_argument("run", type=Path, nargs="?")
    parser.add_argument("--base", type=Path)
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        self_test()
        return
    print(json.dumps(score(args.clips, args.run, args.base), ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
