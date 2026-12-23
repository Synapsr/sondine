"""readable.py's rules and its process, without a model: python3 readable_test.py (standard library only)."""

import json
import os
import sys
import tempfile
import unittest
import unittest.mock
from pathlib import Path

sys.dont_write_bytecode = True
import hyphens
import readable
from readable import Marks, Readable, Tokenizer, format_segments, same_words, vocabulary

FIXTURES = Path(__file__).parents[3] / "packages/engines/src/readable/fixtures"
RULES = FIXTURES / "rules.json"
HYPHENS = FIXTURES / "hyphens.json"


class FixedMarks:
    def __init__(self, tokenizer, window_tokens, marks):
        self.window_tokens = window_tokens
        self.tokenizer = tokenizer
        self.marks_by_id = {
            tokenizer.ids[piece][0]: Marks(m.get("before", ""), m.get("after", ""), tuple(m.get("capitals", ())))
            for piece, m in marks.items()
        }

    def marks(self, tokens):
        assert len(tokens) <= self.window_tokens
        assert (tokens[0], tokens[-1]) == (self.tokenizer.start, self.tokenizer.end)
        return [self.marks_by_id.get(token, Marks()) for token in tokens]


class Rules(unittest.TestCase):
    """The examples native/Tests/SondineReadableTests answers too."""

    def setUp(self):
        self.rules = json.loads(RULES.read_text("utf-8"))
        self.tokenizer = Tokenizer([tuple(piece) for piece in self.rules["vocabulary"]])

    def test_pieces(self):
        for piece in self.rules["pieces"]:
            self.assertEqual([i for i, _ in self.tokenizer.pieces(piece["word"])], piece["ids"], piece["word"])

    def test_cases(self):
        for case in self.rules["cases"]:
            with self.subTest(case["name"]):
                model = FixedMarks(self.tokenizer, case["windowTokens"], case["marks"])
                written = format_segments(model, self.tokenizer, case["segments"], case["language"])
                self.assertEqual(written, case["expected"])
                # What was written has marks now: a second pass changes no segment that got one.
                again = format_segments(model, self.tokenizer, written, case["language"])
                for before, after in zip(written, again):
                    if readable.is_punctuated(before):
                        self.assertEqual(after, before)

    def test_check(self):
        for after in self.rules["check"]["after"]:
            with self.subTest(after["name"]):
                self.assertEqual(same_words(self.rules["check"]["before"], after["segments"]), after["same"])

    def test_vocabulary_file(self):
        # <unk>, then ▁a at -1.5, then another field, which is passed over.
        data = b"\x0a\x0e\x0a\x05<unk>\x15\0\0\0\0\x18\x02" + b"\x0a\x0d\x0a\x04\xe2\x96\x81a\x15\0\0\xc0\xbf\x18\x01" + b"\x12\x02\x01\x02"
        self.assertEqual(vocabulary(data), [("<unk>", 0.0, 2), ("▁a", -1.5, 1)])
        with self.assertRaises(ValueError):
            vocabulary(b"\x0a\x50\x0a")


class Hyphens(unittest.TestCase):
    """French hyphens, as native/Tests/SondineReadableTests answers them too."""

    def setUp(self):
        self.fixture = json.loads(HYPHENS.read_text("utf-8"))

    def test_lists(self):
        self.assertEqual({name: sorted(words) for name, words in hyphens.LISTS.items()}, self.fixture["lists"])

    def test_cases(self):
        for case in self.fixture["cases"]:
            words = case["words"]
            with self.subTest(" ".join(words)):
                families = hyphens.joins(words)
                self.assertEqual(families, case["families"])
                written = []
                for k, word in enumerate(words):
                    first = k < len(families) and families[k] == "fixed" and hyphens.capitals(words, k)[0]
                    second = k > 0 and families[k - 1] == "fixed" and hyphens.capitals(words, k - 1)[1]
                    word = readable.capitalized(word) if first or second else word
                    written.append(word + ("-" if k < len(families) and families[k] else ""))
                self.assertEqual(written, case["expected"])

    def test_check(self):
        # A joining hyphen is no letter; anything else still is.
        self.assertEqual(readable.normalized("peut-"), "peut")
        self.assertEqual(readable.normalized("peut-être"), "peut-être")
        before = [{"speaker": 0, "start": 0, "end": 1, "words": ["peut", "être"]}]
        self.assertTrue(same_words(before, [{**before[0], "words": ["Peut-", "être."]}]))
        self.assertFalse(same_words(before, [{**before[0], "words": ["Peut-", "-être."]}]))


class Process(unittest.TestCase):
    """`Readable` gives back what it was given whatever its process does."""

    SEGMENTS = [
        {"speaker": 0, "start": 0.0, "end": 1.0, "text": "tu viens paul"},
        {"speaker": 1, "start": 0.5, "end": 2.0, "text": "oui"},
    ]
    TOKENS = [
        {"start": 0.0, "end": 0.3, "text": "tu"},
        {"start": 0.3, "end": 0.7, "text": " viens"},
        {"start": 0.7, "end": 1.0, "text": " paul"},
        {"start": 0.5, "end": 2.0, "text": "oui"},
    ]

    def run_script(self, script, language="fr", tokens=TOKENS, cancelled=False):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "fake.py")
            Path(path).write_text("import json, os, sys, time\nopen(sys.argv[0] + '.starts', 'a').write('.')\nr = json.load(sys.stdin)\ns = r['segments']\n" + script)
            subject = Readable(folder, "small")
            subject.command = [sys.executable, path]
            subject.TIMEOUT_S = 5.0 if "sleep" not in script else 0.5
            seen = []
            result = subject.format(self.SEGMENTS, tokens, language, seen.append, lambda: cancelled)
            starts = Path(path + ".starts")
            self.starts = len(starts.read_text()) if starts.exists() else 0
            if seen:
                self.assertIsNone(seen[-1])
                self.assertIsNotNone(seen[0].poll())
            return result

    ANSWER = "print(json.dumps({'checked': True, 'segments': s}))"
    WRITE = "s[0]['words'] = ['Tu', 'viens,', 'Paul ?']; s[1]['words'] = ['Oui.']\n"

    def test_written(self):
        segments, tokens, outcome, reason = self.run_script(self.WRITE + self.ANSWER)
        self.assertEqual((outcome, reason, self.starts), ("small", None, 1))
        self.assertEqual([s["text"] for s in segments], ["Tu viens, Paul ?", "Oui."])
        self.assertEqual([t["text"] for t in tokens], ["Tu", " viens,", " Paul ?", "Oui."])
        for before, after in ((self.SEGMENTS, segments), (self.TOKENS, tokens)):
            for old, new in zip(before, after):
                self.assertEqual({**new, "text": old["text"]}, old)

    def test_hyphen(self):
        # « peut- » « être »: the text has no space there, and the word after the hyphen none before it.
        segments = [{"speaker": 0, "start": 0.0, "end": 1.0, "text": "il est peut être là"}]
        tokens = [
            {"start": 0.0, "end": 0.2, "text": "il"},
            {"start": 0.2, "end": 0.4, "text": " est"},
            {"start": 0.4, "end": 0.6, "text": " peut"},
            {"start": 0.6, "end": 0.8, "text": " être"},
            {"start": 0.8, "end": 1.0, "text": " là"},
        ]
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "fake.py")
            Path(path).write_text(
                "import json, sys\nr = json.load(sys.stdin)\ns = r['segments']\n"
                "s[0]['words'] = ['Il', 'est', 'peut-', 'être', 'là.']\n" + self.ANSWER
            )
            subject = Readable(folder, "small")
            subject.command = [sys.executable, path]
            written, written_tokens, outcome, _ = subject.format(segments, tokens, "fr")
        self.assertEqual((written[0]["text"], outcome), ("Il est peut-être là.", "small"))
        self.assertEqual([t["text"] for t in written_tokens], ["Il", " est", " peut-", "être", " là."])
        self.assertEqual([(t["start"], t["end"]) for t in written_tokens], [(t["start"], t["end"]) for t in tokens])

    def test_without_tokens(self):
        segments, tokens, outcome, _ = self.run_script(self.WRITE + self.ANSWER, tokens=None)
        self.assertEqual((segments[1]["text"], tokens, outcome), ("Oui.", None, "small"))

    def failed(self, reason, tokens=TOKENS):
        return (self.SEGMENTS, tokens, "failed", reason)

    def test_failures(self):
        # The script, the reason said, and how many times it was started.
        for name, (script, reason, starts) in {
            "exits": ("sys.exit(3)", "exit-3", 2),
            "exits after its answer": (self.ANSWER + "\nsys.exit(1)", "exit-1", 2),
            "names its error": ("print(json.dumps({'error': 'MemoryError'})); sys.exit(1)", "exit-1-MemoryError", 2),
            "says more than a type": ("print(json.dumps({'error': 'tu viens paul'})); sys.exit(1)", "exit-1", 2),
            "is killed": ("os.kill(os.getpid(), 9)", "signal-9", 2),
            "writes no JSON": ("print('no')", "bad-answer", 1),
            "writes nothing": ("", "bad-answer", 1),
            "writes another shape": ("print('[1]')", "bad-answer", 1),
            "hangs": ("time.sleep(30)", "timeout", 1),
            "says it changed a word": ("print(json.dumps({'checked': False, 'segments': s}))", "words-changed", 1),
            "changes a word and says nothing": ("s[0]['words'][0] = 'Vous'\n" + self.ANSWER, "words-changed", 1),
            "moves a time": ("s[0]['end'] = 9\n" + self.ANSWER, "words-changed", 1),
            "loses a segment": ("s.pop()\n" + self.ANSWER, "words-changed", 1),
        }.items():
            with self.subTest(name):
                self.assertEqual(self.run_script(script), self.failed(reason))
                self.assertEqual(self.starts, starts)

    def test_tokens_mismatch(self):
        fewer = self.TOKENS[1:]
        result = self.run_script(self.WRITE + self.ANSWER, tokens=fewer)
        self.assertEqual((result, self.starts), (self.failed("tokens-mismatch", fewer), 1))

    def test_second_try(self):
        # Dies the first time only: the marks are written, and why it took two is said.
        once = "if len(open(sys.argv[0] + '.starts').read()) == 1: os.kill(os.getpid(), 9)\n"
        segments, _, outcome, reason = self.run_script(once + self.WRITE + self.ANSWER)
        self.assertEqual((segments[1]["text"], outcome, reason, self.starts), ("Oui.", "small", "signal-9", 2))

    def test_no_second_try(self):
        self.assertEqual(self.run_script("sys.exit(1)", cancelled=True), self.failed("exit-1"))
        self.assertEqual(self.starts, 1)
        with unittest.mock.patch.object(Readable, "RETRY_S", 0.0):
            self.assertEqual(self.run_script("sys.exit(1)"), self.failed("exit-1"))
        self.assertEqual(self.starts, 1)

    def test_no_program(self):
        subject = Readable("/nowhere", "small")
        subject.command = ["/nowhere/python"]
        self.assertEqual(subject.format(self.SEGMENTS, self.TOKENS, "fr"), self.failed("spawn"))

    def test_no_model(self):
        # The program itself, which says its error's type: no ONNX Runtime here, or no such file.
        *given, reason = Readable("/nowhere", "small").format(self.SEGMENTS, self.TOKENS, "fr")
        self.assertEqual(given, [self.SEGMENTS, self.TOKENS, "failed"])
        self.assertIn(reason, ("exit-1-ModuleNotFoundError", "exit-1-NoSuchFile"))

    def test_other_languages(self):
        for language in ("ja", "tr", None):
            self.assertEqual(self.run_script("sys.exit(1)", language), (self.SEGMENTS, self.TOKENS, None, None))


if __name__ == "__main__":
    unittest.main()
