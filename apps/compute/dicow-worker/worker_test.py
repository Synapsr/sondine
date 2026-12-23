"""worker.py's choice of a language, without a model: python3 worker_test.py (standard library only)."""

import contextlib
import importlib.util
import io
import json
import math
import sys
import unittest
import unittest.mock
from pathlib import Path

sys.dont_write_bytecode = True
# The server's libraries, which the choice does not use.
for name in ("numpy", "torch", "torch.nn", "torch.nn.functional", "transformers"):
    sys.modules.setdefault(name, unittest.mock.MagicMock())
from worker import STNO_HZ, choose_language, language_windows

EXAMPLES = Path(__file__).parents[3] / "packages/engines/src/dicow-native/fixtures"


def examples(name):
    lines = (EXAMPLES / name).read_text("utf-8").splitlines()
    assert lines
    return [line.split("\t") for line in lines]


class Language(unittest.TestCase):
    """The examples native/dicow-worker/dicow-turns-test.c answers too."""

    def test_choice(self):
        for expected, *columns in examples("language.tsv"):
            windows = [
                {lang: math.log(max(float(p), 1e-30)) for lang, p in (item.split("=") for item in column.split())}
                for column in columns
            ]
            with self.subTest(columns):
                self.assertEqual(choose_language(windows), expected)

    def test_windows(self):
        for seconds, spans, expected in examples("language-windows.tsv"):
            voiced = [False] * round(float(seconds) * STNO_HZ)
            for span in spans.split():
                start, end = (round(float(s) * STNO_HZ) for s in span.split("-"))
                voiced[start:end] = [True] * (end - start)
            with self.subTest(seconds=seconds, spans=spans):
                starts = [start / STNO_HZ for start in language_windows(voiced)]
                self.assertEqual(starts, [float(s) for s in expected.split()])


class MissingFile(unittest.TestCase):
    """readable.py and hyphens.py go together: without either, the worker refuses to start."""

    def test_refuses(self):
        for name in ("hyphens", "readable"):
            with unittest.mock.patch.dict(sys.modules, {name: None}), self.subTest(name):
                if name == "hyphens":
                    sys.modules.pop("readable", None)
                spec = importlib.util.spec_from_file_location("worker_alone", Path(__file__).with_name("worker.py"))
                module = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(module)
                out = io.StringIO()
                with contextlib.redirect_stdout(out):
                    self.assertEqual(module.main(), 1)
                fatal = json.loads(out.getvalue())
                self.assertEqual(fatal["type"], "fatal")
                self.assertEqual(fatal["error"]["code"], "file_missing")
                self.assertIn(f"{name}.py", fatal["error"]["message"])


if __name__ == "__main__":
    unittest.main()
