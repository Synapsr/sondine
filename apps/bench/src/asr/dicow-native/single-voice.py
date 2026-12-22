"""One reader at a time: does DiCoW hold against an engine without voices? (Multilingual LibriSpeech, CC-BY-4.0)

  single-voice.py prepare DOWNLOADS OUT      DOWNLOADS/<language>.parquet, the test parts of
                                             facebook/multilingual_librispeech at 2e83e61
  single-voice.py score CORPUS RUN [RUN...]  RUN/<clip>.json, the workers' `end` messages; prints figures only

prepare writes, for each of French, German, Spanish and Italian, ten clips of
about two minutes, one reader each: the reader's utterances of one chapter in
the book's order, 0.5 s of silence between two (mix.pcm and reference.json, as
the other corpora). The readers are the test part's first ten by number.
score pools the word errors of a language over its clips, voices ignored: case
and punctuation out, apostrophes and hyphens split words. Numbers are left as
written, so an engine that writes digits loses there; `digits` counts them.
Needs numpy, pyarrow and soundfile (prepare), meeteval (score).
"""

from __future__ import annotations

import io
import json
import re
import sys
import unicodedata
from collections import defaultdict
from pathlib import Path

LANGUAGES = {"french": "fr", "german": "de", "spanish": "es", "italian": "it"}
RATE = 16_000
READERS = 10
SECONDS = 120.0


def prepare(downloads: Path, out: Path) -> None:
    import numpy as np
    import pyarrow.parquet as parquet
    import soundfile

    gap = np.zeros(RATE // 2, np.int16)
    for name, language in LANGUAGES.items():
        file = parquet.ParquetFile(downloads / f"{name}.parquet")
        rows = file.read(columns=["id", "speaker_id", "chapter_id", "begin_time", "audio_duration", "transcript"]).to_pylist()
        readers = defaultdict(lambda: defaultdict(list))
        for row in rows:
            readers[int(row["speaker_id"])][int(row["chapter_id"])].append(row)
        chosen = {}
        for reader in sorted(readers):
            # The chapter that holds the most of them, so that the reading follows itself.
            chapter = max(readers[reader].values(), key=lambda c: sum(r["audio_duration"] for r in c))
            clip, total = [], 0.0
            for row in sorted(chapter, key=lambda r: r["begin_time"]):
                if total < SECONDS:
                    clip.append(row)
                    total += row["audio_duration"]
            if total >= SECONDS / 2 and len(chosen) < READERS:
                chosen[reader] = clip
        wanted, audio = {r["id"] for c in chosen.values() for r in c}, {}
        for batch in file.iter_batches(batch_size=64, columns=["id", "audio"]):
            for row in batch.to_pylist():
                if row["id"] in wanted:
                    samples, rate = soundfile.read(io.BytesIO(row["audio"]["bytes"]), dtype="float32")
                    assert rate == RATE and samples.ndim == 1
                    audio[row["id"]] = np.clip(np.round(samples * 32768), -32768, 32767).astype(np.int16)
        seconds = 0.0
        for reader, clip in chosen.items():
            parts, segments, n = [gap], [], len(gap)
            for row in clip:
                a = audio[row["id"]]
                segments.append({"speaker": "A", "start": n / RATE, "end": (n + len(a)) / RATE, "text": row["transcript"]})
                parts += [a, gap]
                n += len(a) + len(gap)
            folder = out / f"{language}-{reader}"
            folder.mkdir(parents=True, exist_ok=True)
            (folder / "mix.pcm").write_bytes(np.concatenate(parts).astype("<i2").tobytes())
            reference = {"meeting": folder.name, "license": "CC-BY-4.0 (Multilingual LibriSpeech)", "language": language, "rate": RATE, "mix": {"pcm": "mix.pcm"}, "segments": segments}
            (folder / "reference.json").write_text(json.dumps(reference, ensure_ascii=False))
            seconds += n / RATE
        print(f"{language}: {len(chosen)} readers, {seconds / 60:.1f} min")


def words(text: str) -> list[str]:
    return re.sub(r"[\W_]+", " ", unicodedata.normalize("NFC", text).lower()).split()


def score(corpus: Path, runs: list[Path]) -> None:
    from meeteval.wer.wer.siso import siso_word_error_rate

    for run in runs:
        for language in LANGUAGES.values():
            total, digits, by_clip, voices, seconds, wall = [0, 0, 0, 0], 0, [], 0, 0.0, 0.0
            for path in sorted(corpus.glob(f"{language}-*/reference.json")):
                end_path = run / f"{path.parent.name}.json"
                if not end_path.exists():
                    continue
                end = json.loads(end_path.read_text())
                reference = words(" ".join(s["text"] for s in json.loads(path.read_text())["segments"]))
                segments = sorted(end["segments"], key=lambda s: s["start"])
                hypothesis = words(" ".join(s["text"] for s in segments))
                rate = siso_word_error_rate(" ".join(reference), " ".join(hypothesis))
                for i, x in enumerate((rate.length, rate.insertions, rate.deletions, rate.substitutions)):
                    total[i] += x
                digits += sum(w[0].isdigit() for w in hypothesis)
                by_clip.append(round(100 * rate.error_rate, 1))
                voices += len({s["speaker"] for s in segments}) > 1
                seconds += (path.parent / "mix.pcm").stat().st_size / 2 / RATE
                wall += end["wall_s"]
            if by_clip:
                n = total[0]
                print(
                    f"{run.name:24s} {language} {len(by_clip)} clips {n} words WER {100 * sum(total[1:]) / n:.2f} % "
                    f"(ins {100 * total[1] / n:.1f}, del {100 * total[2] / n:.1f}, sub {100 * total[3] / n:.1f}) "
                    f"digits {digits}, clips with several voices {voices}, {seconds / wall:.1f}x, by clip {sorted(by_clip)}"
                )


if __name__ == "__main__":
    if sys.argv[1] == "prepare":
        prepare(Path(sys.argv[2]), Path(sys.argv[3]))
    else:
        score(Path(sys.argv[2]), [Path(p) for p in sys.argv[3:]])
