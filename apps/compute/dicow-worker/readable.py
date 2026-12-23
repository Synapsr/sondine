#!/usr/bin/env python3
"""Capitals and punctuation over a transcript that has none, on the CPU (ADR 066).

DiCoW writes most of its text without either. A small text model reads each voice's
words, in order, and says where the marks go; the words never change. In French,
hyphens.py then joins the words written apart (« peut- » « être »). The rules
are those of the Mac's `sondine-readable`, and both answer the same golden
examples (packages/engines/src/readable/fixtures/rules.json, hyphens.json).

    readable.py --size large|small MODEL.onnx VOCABULARY.model

One JSON request on stdin, one answer on stdout: `{"language", "segments":
[{"speaker", "start", "end", "words", "corrected"?}]}`, then `{"checked",
"segments"}`. `checked` is false when a word would have changed: the segments
are then the request's. A failure exits with 1 and `{"error": its type}`. worker.py runs it as a process of its own for each
request (`Readable`), so that nothing here can take a transcription with it.

Privacy: never writes text to disk or stderr.
"""
from __future__ import annotations

import json
import os
import struct
import subprocess
import sys
import time
import unicodedata
from typing import Any, Callable, NamedTuple

import hyphens

# A voice silent this long, in seconds, has finished its sentence.
TURN_GAP = 1.0
# Tokens a window shares with the next: neither trusts its last ones.
OVERLAP = 16
MARKS = frozenset('.,?!;:…¿¡"«»')
SENTENCE_ENDS = frozenset(".?!…")
# The marks the model may write; any other label is left out.
WRITTEN = frozenset(".,?")
# Of the 47 languages both models know, those written with these marks and measured
# (bench/results/readable-languages-2026-12-22.md). Another comes back as it was.
LANGUAGES = frozenset("bg de en es et fi fr hr hu id it kk ky lt lv mk nl pl pt ro ru sr uk".split())
SPACE = "\u2581"


class Marks(NamedTuple):
    """What the model says of one token."""

    before: str = ""
    after: str = ""
    # For each character of the token, whether it is a capital.
    capitals: tuple[bool, ...] = ()


class Tokenizer:
    """A SentencePiece unigram vocabulary: one word to its most probable pieces."""

    def __init__(self, pieces: list[tuple[str, float, int]]) -> None:
        self.ids: dict[str, tuple[int, float]] = {}
        named: dict[str, int] = {}
        for index, (text, score, kind) in enumerate(pieces):
            if kind == 1:
                self.ids[text] = (index, score)
            else:
                named[text] = index
        self.longest = max(map(len, self.ids))
        # SentencePiece's own penalty below the least probable piece.
        self.unknown_score = min(0.0, *(score for _, score in self.ids.values())) - 10.0
        self.unknown, self.start, self.end = named["<unk>"], named["<s>"], named["</s>"]
        self.known: dict[str, list[tuple[int, str]]] = {}

    @classmethod
    def read(cls, path: str) -> Tokenizer:
        with open(path, "rb") as file:
            return cls(vocabulary(file.read()))

    def pieces(self, word: str) -> list[tuple[int, str]]:
        """The ids and texts of a word's pieces, a leading ▁ on the first."""
        if word not in self.known:
            self.known[word] = self._pieces(word)
        return self.known[word]

    def _pieces(self, word: str) -> list[tuple[int, str]]:
        text = SPACE + unicodedata.normalize("NFKC", word)
        count = len(text)
        best = [0.0] + [float("-inf")] * count
        origin = [0] * (count + 1)
        for i in range(count):
            for j in range(i + 1, min(count, i + self.longest) + 1):
                piece = self.ids.get(text[i:j])
                if piece is not None and best[i] + piece[1] > best[j]:
                    best[j], origin[j] = best[i] + piece[1], i
            if best[i] + self.unknown_score > best[i + 1]:
                best[i + 1], origin[i + 1] = best[i] + self.unknown_score, i
        found: list[tuple[int, str]] = []
        j = count
        while j > 0:
            part = text[origin[j] : j]
            index = self.ids[part][0] if part in self.ids else self.unknown
            # Neighbouring unknown characters are one piece.
            if index == self.unknown and found and found[-1][0] == self.unknown:
                found[-1] = (index, part + found[-1][1])
            else:
                found.append((index, part))
            j = origin[j]
        return found[::-1]


def vocabulary(data: bytes) -> list[tuple[str, float, int]]:
    """`ModelProto.pieces` (field 1) of a SentencePiece file: `piece` (1), `score` (2), `type` (3)."""

    def fields(data: bytes):
        at = 0

        def varint() -> int:
            nonlocal at
            value = shift = 0
            while True:
                byte = data[at]
                at += 1
                value |= (byte & 0x7F) << shift
                if byte < 0x80:
                    return value
                shift += 7

        while at < len(data):
            key = varint()
            if key & 7 == 0:
                yield key >> 3, varint()
                continue
            size = {1: 8, 5: 4}.get(key & 7) or (varint() if key & 7 == 2 else None)
            if size is None or at + size > len(data):
                raise ValueError("not a SentencePiece model")
            yield key >> 3, data[at : at + size]
            at += size

    pieces = []
    for field, body in fields(data):
        if field == 1 and isinstance(body, bytes):
            piece = dict(fields(body))
            score = struct.unpack("<f", piece[2])[0] if 2 in piece else 0.0
            pieces.append((piece[1].decode("utf-8"), score, piece.get(3, 1)))
    return pieces


class OnnxPunctuation:
    """One of 1-800-BAD-CODE's two models (Apache-2.0), in int8, on the CPU."""

    # Its window, and the first of its `post_labels`; the others are other scripts' marks.
    # The large one's second label is for acronyms (« U.S. »): left out.
    SIZES = {"large": (256, ("", "", ".", ",", "?")), "small": (128, ("", ".", ",", "?"))}
    BEFORE = ("", "¿")

    def __init__(self, path: str, size: str, threads: int) -> None:
        import onnxruntime

        self.window_tokens, self.after = self.SIZES[size]
        options = onnxruntime.SessionOptions()
        options.intra_op_num_threads = threads
        options.inter_op_num_threads = 1
        options.add_session_config_entry("session.intra_op.allow_spinning", "0")
        options.log_severity_level = 4
        self.session = onnxruntime.InferenceSession(path, options, providers=["CPUExecutionProvider"])

    def marks(self, tokens: list[int]) -> list[Marks]:
        import numpy

        before, after, capitals = self.session.run(
            ["pre_preds", "post_preds", "cap_preds"], {"input_ids": numpy.array([tokens], numpy.int64)}
        )

        def label(index: int, labels: tuple[str, ...]) -> str:
            return labels[index] if index < len(labels) else ""

        return [
            Marks(label(b, self.BEFORE), label(a, self.after), tuple(c))
            for b, a, c in zip(before[0].tolist(), after[0].tolist(), capitals[0].tolist())
        ]


def unmarked(word: str) -> str:
    """A word without its marks; « 3.5 » and « 10,000 » keep theirs."""
    return "".join(
        c
        for i, c in enumerate(word)
        if c not in MARKS or (0 < i < len(word) - 1 and word[i - 1].isnumeric() and word[i + 1].isnumeric())
    )


def normalized(word: str) -> str:
    """What must not change of a word: its letters and digits, whatever their case. A
    hyphen at its end joins it to the next word (« peut- » « être »), and is no letter."""
    text = "".join(c for c in unmarked(word) if not c.isspace()).lower()
    return text[:-1] if text.endswith("-") else text


def glued(before: str, after: str) -> bool:
    """Whether the pass joined this word to the next: it ends with a hyphen it did not have."""
    return after.endswith("-") and not before.endswith("-")


def joined(before: list[str], after: list[str]) -> str:
    """A segment's written words as its text: a space between two, none after a joining hyphen."""
    return "".join(word + ("" if k + 1 == len(after) or glued(before[k], word) else " ") for k, word in enumerate(after))


def is_punctuated(segment: dict[str, Any]) -> bool:
    """Whether the engine, or an earlier pass, punctuated it. A corrected word's marks are the user's."""
    corrected = segment.get("corrected") or ()
    return any(i not in corrected and unmarked(word) != word for i, word in enumerate(segment["words"]))


def same_words(before: list[dict[str, Any]], after: list[dict[str, Any]]) -> bool:
    """The check on everything returned: the same words, in the same places, and
    exactly those that had marks or that the user corrected."""
    if len(before) != len(after):
        return False
    for old, new in zip(before, after):
        if {**new, "words": old["words"]} != old or len(old["words"]) != len(new["words"]):
            return False
        untouched, corrected = is_punctuated(old), old.get("corrected") or ()
        for i, (a, b) in enumerate(zip(old["words"], new["words"])):
            if a != b and (untouched or i in corrected or normalized(a) != normalized(b)):
                return False
    return True


def capital(character: str) -> str:
    """Its capital, when that one's small letter is the same again: not « ß », nor a Turkish « ı »."""
    upper = character.upper()
    return upper if len(upper) == 1 and upper.lower() == character else character


def capitalized(word: str) -> str:
    at = len(word) - len(word.lstrip("¿"))
    return word[:at] + capital(word[at : at + 1]) + word[at + 1 :]


def token_marks(model: Any, tokenizer: Tokenizer, tokens: list[int]) -> list[Marks]:
    room = model.window_tokens - 2
    result: list[Marks] = []
    start = 0
    while True:
        end = min(len(tokens), start + room)
        window = model.marks([tokenizer.start, *tokens[start:end], tokenizer.end])
        if len(window) != end - start + 2:
            raise ValueError("the model answered for another window")
        last = end == len(tokens)
        result += window[len(result) - start + 1 : (end if last else end - OVERLAP) - start + 1]
        if last:
            return result
        start = end - 2 * OVERLAP


def write(model: Any, tokenizer: Tokenizer, bare: list[str], language: str) -> list[str]:
    pieces = [tokenizer.pieces(word) for word in bare]
    marks = token_marks(model, tokenizer, [index for word in pieces for index, _ in word])
    at = 0
    words = []
    for text, mine in zip(bare, pieces):
        said = marks[at : at + len(mine)]
        at += len(mine)
        capitals = [
            place < len(mark.capitals) and mark.capitals[place]
            for (_, piece), mark in zip(mine, said)
            for place, character in enumerate(piece)
            if character != SPACE
        ]
        word = "".join(
            capital(c) if i < len(capitals) and capitals[i] else c for i, c in enumerate(text)
        )
        if said[0].before == "¿":
            word = "¿" + word
        if said[-1].after in WRITTEN:
            word += " ?" if said[-1].after == "?" and language == "fr" else said[-1].after
        words.append(word)
    return words


def format_segments(
    model: Any, tokenizer: Tokenizer, segments: list[dict[str, Any]], language: str | None
) -> list[dict[str, Any]] | None:
    """As many words back as given, each in its place. None when a word would have changed."""
    if language not in LANGUAGES:
        return segments
    result = [{**segment, "words": list(segment["words"])} for segment in segments]
    punctuated = [is_punctuated(segment) for segment in segments]

    def pauses(before: int, after: int) -> bool:
        return before != after and segments[after]["start"] - segments[before]["end"] >= TURN_GAP

    def opens(segment: int, before: int) -> bool:
        """Whether a segment starts a sentence after the same voice's segment before it."""
        if segment == before:
            return False
        return pauses(before, segment) or (punctuated[before] and segments[before]["words"][-1][-1:] in SENTENCE_ENDS)

    for speaker in sorted({segment["speaker"] for segment in segments}):
        order = [i for i, segment in enumerate(segments) if segment["speaker"] == speaker]
        order.sort(key=lambda i: segments[i]["start"])
        if all(punctuated[i] for i in order):
            continue
        # The model reads the punctuated segments too, without their marks: they are the others' context.
        places = [(i, k) for i in order for k, word in enumerate(segments[i]["words"]) if normalized(word)]
        if not places:
            continue
        words = write(model, tokenizer, [normalized(segments[i]["words"][k]) for i, k in places], language)
        for n, (segment, k) in enumerate(places):
            word, original = words[n], segments[segment]["words"][k]
            # « NATO », « SM10 », or a name inside a sentence: a capital the engine heard.
            if sum(c.isupper() for c in original) >= 2 or (k > 0 and original[0].isupper()):
                at = word.lower().find(original.lower())
                if at >= 0:
                    word = word[:at] + original + word[at + len(original) :]
            if n == 0 or opens(segment, places[n - 1][0]):
                word = capitalized(word)
            if n + 1 == len(places) or pauses(segment, places[n + 1][0]):
                word = word.removesuffix(",")
                if word[-1:] not in (".", "?"):
                    word += "."
            words[n] = word
        if language == "fr":
            hyphenate(segments, places, words, punctuated)
        for (segment, k), word in zip(places, words):
            if not punctuated[segment] and k not in (segments[segment].get("corrected") or ()):
                result[segment]["words"][k] = word
    return result if same_words(segments, result) else None


def hyphenate(
    segments: list[dict[str, Any]], places: list[tuple[int, int]], words: list[str], punctuated: list[bool]
) -> None:
    """French words written apart take back their hyphen (hyphens.py): within one segment,
    between two neighbouring words the user did not correct, when the first has no mark after it."""
    start = 0
    while start < len(places):
        end = start + 1
        while end < len(places) and places[end] == (places[start][0], places[end - 1][1] + 1):
            end += 1
        segment = places[start][0]
        corrected = segments[segment].get("corrected") or ()
        if not punctuated[segment]:
            bare = [normalized(segments[segment]["words"][k]) for _, k in places[start:end]]
            for i, family in enumerate(hyphens.joins(bare)):
                n = start + i
                if family is None or places[n][1] in corrected or places[n + 1][1] in corrected:
                    continue
                if not words[n][-1:].isalnum():
                    continue
                first, second = hyphens.capitals(bare, i) if family == "fixed" else (False, False)
                words[n] = (capitalized(words[n]) if first else words[n]) + "-"
                if second:
                    words[n + 1] = capitalized(words[n + 1])
        start = end


# What readable.py may say of its own failure: an exception's type, never its message.
# The last two lines' are ONNX Runtime's.
ERRORS = frozenset(
    "AssertionError AttributeError FileNotFoundError ImportError IndexError JSONDecodeError KeyError MemoryError "
    "ModuleNotFoundError OSError PermissionError RuntimeError TypeError UnicodeDecodeError ValueError "
    "DeviceReset EPFail EngineError Fail InvalidArgument InvalidGraph InvalidProtobuf ModelLoadCanceled ModelLoaded "
    "ModelRequiresCompilation NoModel NoSuchFile NotFound NotImplemented RuntimeException".split()
)


class Failure(Exception):
    """Why the marks could not be written, in a closed list: `spawn`, `timeout`, `signal-N`,
    `exit-N` with an exception's type when it is one of ERRORS, `bad-answer`, `words-changed`,
    `tokens-mismatch`."""

    def __init__(self, reason: str, died: bool = False) -> None:
        super().__init__(reason)
        self.reason = reason
        self.died = died


class Written(NamedTuple):
    segments: list[dict[str, Any]]
    tokens: list[dict[str, Any]] | None
    # The model's size, « failed », or None in a language it does not write.
    outcome: str | None
    # Why it failed; with a size, why its first process died before the second wrote.
    reason: str | None = None


class Readable:
    """Runs this file as a process of its own for each request, in a request's own time."""

    TIMEOUT_S = 120.0
    # A process dead sooner than this is started once more.
    RETRY_S = 5.0

    def __init__(self, folder: str, size: str, threads: int = 2) -> None:
        self.size = size
        self.command = [
            sys.executable, os.path.abspath(__file__), "--size", size, "--threads", str(threads),
            os.path.join(folder, "q8.onnx"), os.path.join(folder, "sp.model"),
        ]  # fmt: skip

    def format(
        self,
        segments: list[dict[str, Any]],
        tokens: list[dict[str, Any]] | None,
        language: str | None,
        running: Callable[[subprocess.Popen[bytes] | None], None] = lambda process: None,
        cancelled: Callable[[], bool] = lambda: False,
    ) -> Written:
        """The segments and tokens with their marks, their times untouched; both as given
        whatever goes wrong, and in a language the model does not write."""
        if language not in LANGUAGES or not segments:
            return Written(segments, tokens, None)
        first: str | None = None
        while True:
            started = time.monotonic()
            try:
                return Written(*self._written(segments, tokens, language, running), self.size, first)
            except Failure as failure:
                soon = time.monotonic() - started < self.RETRY_S
                if first is None and failure.died and soon and not cancelled():
                    first = failure.reason
                    continue
                return Written(segments, tokens, "failed", failure.reason)
            except Exception:  # Never the text's words in a message, and never the transcription's end.
                return Written(segments, tokens, "failed", "bad-answer")

    def _written(
        self,
        segments: list[dict[str, Any]],
        tokens: list[dict[str, Any]] | None,
        language: str,
        running: Callable[[subprocess.Popen[bytes] | None], None],
    ) -> tuple[list[dict[str, Any]], list[dict[str, Any]] | None]:
        request = [
            {"speaker": s["speaker"], "start": s["start"], "end": s["end"], "words": s["text"].split()}
            for s in segments
        ]
        body = json.dumps({"language": language, "segments": request}).encode("utf-8")
        try:
            process = subprocess.Popen(
                self.command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL
            )
        except (OSError, subprocess.SubprocessError):
            raise Failure("spawn") from None
        try:
            running(process)
            output, _ = process.communicate(body, timeout=self.TIMEOUT_S)
        except subprocess.TimeoutExpired:
            raise Failure("timeout") from None
        finally:
            if process.poll() is None:
                process.kill()
                process.communicate()
            running(None)
        if process.returncode < 0:
            raise Failure(f"signal-{-process.returncode}", died=True)
        try:
            answer = json.loads(output)
        except ValueError:
            answer = None
        if process.returncode > 0:
            error = answer.get("error") if isinstance(answer, dict) else None
            named = f"-{error}" if isinstance(error, str) and error in ERRORS else ""
            raise Failure(f"exit-{process.returncode}{named}", died=True)
        try:
            written, checked = answer["segments"], answer["checked"]
            # Checked again here: what the other process says is not taken on trust.
            same = checked is True and same_words(request, written)
        except Exception:
            raise Failure("bad-answer") from None
        if not same:
            raise Failure("words-changed")
        words = [word for segment in written for word in segment["words"]]
        # A word after a joining hyphen is glued to it: no space before it.
        after_hyphen = [
            k > 0 and glued(r["words"][k - 1], w["words"][k - 1])
            for r, w in zip(request, written)
            for k in range(len(w["words"]))
        ]
        if tokens is not None:
            if len(tokens) != len(words):
                raise Failure("tokens-mismatch")
            tokens = [
                {**token, "text": " " + word if token["text"].startswith(" ") and not glue else word}
                for token, word, glue in zip(tokens, words, after_hyphen)
            ]
        return [{**s, "text": joined(r["words"], w["words"])} for s, r, w in zip(segments, request, written)], tokens


def main(arguments: list[str]) -> int:
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("--size", choices=sorted(OnnxPunctuation.SIZES), required=True)
    parser.add_argument("--threads", type=int, default=2)
    parser.add_argument("model")
    parser.add_argument("vocabulary")
    options = parser.parse_args(arguments)
    # After everything else on a busy host, and the first to go if the container's memory runs out.
    os.nice(10)
    try:
        with open("/proc/self/oom_score_adj", "w") as file:
            file.write("1000")
    except OSError:
        pass
    try:
        request = json.load(sys.stdin.buffer)
        written = format_segments(
            OnnxPunctuation(options.model, options.size, options.threads),
            Tokenizer.read(options.vocabulary),
            request["segments"],
            request.get("language"),
        )
        answer = {"checked": written is not None, "segments": request["segments"] if written is None else written}
        sys.stdout.buffer.write(json.dumps(answer, ensure_ascii=False).encode("utf-8") + b"\n")
    except Exception as error:
        # Its type alone: its message may quote the transcript.
        sys.stdout.write(json.dumps({"error": type(error).__name__}) + "\n")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
