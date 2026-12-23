"""Precision and recall of the French hyphens' rule (bench/results/hyphens-2026-12-23.md).

  score-hyphens.py TEXT [--modern]   texts with their hyphens (prepare-hyphens.py), taken out
  score-hyphens.py --dicow RUN       every join made on DiCoW's text, one <meeting>.json each,
                                     with four words of context, to judge by hand

The rule is the server's (apps/compute/dicow-worker/hyphens.py), which the
Mac's answers word for word. It reads each line's words without their marks,
the worst case: in the app the model's commas also stop a join. --modern does
not count « au delà » and « là dedans », written both ways in the same
1880-1930 books and joined today. Standard library only.
"""

from __future__ import annotations

import collections
import json
import re
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[5] / "apps/compute/dicow-worker"))
import hyphens  # noqa: E402

LEAD = "«»\"“”'(—–-[*_‘’"
TRAIL = ".,;:!?…»\"“”)]*_"
PRONOUNS = frozenset("je tu il elle on nous vous ils elles moi toi y en le la les lui leur t".split())
L = hyphens.LISTS
NUMBERS = (
    L["units"] | L["unitOrdinals"] | L["teens"] | L["teenOrdinals"] | L["tens"]
    | frozenset("un une unième vingts vingtième".split())
)
OLD_SPELLINGS = {("au", "delà"), ("là", "dedans")}


def words_of(line: str) -> list[tuple[str, bool]]:
    """Each bare word of a line in small letters, and whether a hyphen joined it to the next."""
    line = line.replace("’", "'").replace("‑", "-").replace("\u00a0", " ")
    # « comptes.qui »: a sentence glued to the next in the source.
    line = re.sub(r"([.!?;:])(?=[^\W\d_])", r"\1 ", line)
    out: list[tuple[str, bool]] = []
    for raw in line.split():
        token = raw.strip(LEAD).rstrip(TRAIL)
        parts = token.split("-")
        if any(part == "" for part in parts):
            out += [(part.lower(), False) for part in parts if part]
        else:
            out += [(part.lower(), k < len(parts) - 1) for k, part in enumerate(parts)]
    return out


def family_of(words: list[str], i: int) -> str:
    """The family a hyphen of the text belongs to, whatever the rule does with it."""
    prev, a, b = words[i - 1] if i > 0 else "", words[i], words[i + 1]
    nxt = words[i + 2] if i + 2 < len(words) else ""
    if b == "ce" and a in ("est", "qu'est", "n'est"):
        return "est-ce"
    if (a, b) == ("peut", "être"):
        return "peut-être"
    if (a, b) == ("c'est", "à") or ((a, b) == ("à", "dire") and prev == "c'est"):
        return "c'est-à-dire"
    if b in ("même", "mêmes"):
        return "même"
    if a in ("là", "ci") or b in ("là", "ci"):
        return "là-ci"
    if b in PRONOUNS or a == "t":
        return "inversion"
    if a in NUMBERS and b in NUMBERS:
        return "number"
    if any(key in hyphens.FIXED for key in ((a, b), (a, b, nxt), (prev, a, b))):
        return "fixed"
    return "other"


def score(path: str, modern: bool) -> None:
    right, wrong, hyphenated, found = (collections.Counter() for _ in range(4))
    total = 0
    elapsed = 0.0
    for line in open(path, encoding="utf-8"):
        pairs = words_of(line)
        words = [word for word, _ in pairs]
        total += len(words)
        started = time.perf_counter()
        joined = hyphens.joins(words)
        elapsed += time.perf_counter() - started
        for i, family in enumerate(joined):
            if modern and (words[i], words[i + 1]) in OLD_SPELLINGS:
                continue
            truth = pairs[i][1]
            if truth:
                hyphenated[family_of(words, i)] += 1
                if family is not None:
                    found[family_of(words, i)] += 1
            if family is not None:
                (right if truth else wrong)[family] += 1
    print(f"{path}: {total:,} words, {elapsed * 1e6 / max(1, total):.2f} µs a word")
    print(f"{'family':<14}{'joined':>8}{'right':>8}{'precision':>11}{'hyphens':>10}{'found':>8}{'recall':>9}")
    for family in sorted(set(right) | set(wrong) | set(hyphenated)) + ["all"]:
        r = sum(right.values()) if family == "all" else right[family]
        n = r + (sum(wrong.values()) if family == "all" else wrong[family])
        h = sum(hyphenated.values()) if family == "all" else hyphenated[family]
        f = sum(found.values()) if family == "all" else found[family]
        precision = f"{100 * r / n:.2f} %" if n else "–"
        recall = f"{100 * f / h:.2f} %" if h else "–"
        print(f"{family:<14}{n:>8}{r:>8}{precision:>11}{h:>10}{f:>8}{recall:>9}")


def dicow(run: str) -> None:
    count = collections.Counter()
    for file in sorted(Path(run).glob("*.json")):
        for segment in json.loads(file.read_text("utf-8"))["segments"]:
            words = [word.strip(LEAD).rstrip(TRAIL).lower().replace("’", "'") for word in segment["text"].split()]
            for i, family in enumerate(hyphens.joins(words)):
                if family is not None:
                    count[family] += 1
                    print(f"{family:<13}{' '.join(words[max(0, i - 4) : i])} [{words[i]}-{words[i + 1]}] {' '.join(words[i + 2 : i + 6])}")
    print(dict(count), sum(count.values()), file=sys.stderr)


if __name__ == "__main__":
    if sys.argv[1] == "--dicow":
        dicow(sys.argv[2])
    else:
        score(sys.argv[1], "--modern" in sys.argv)
