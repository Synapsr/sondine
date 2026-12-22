"""AMI meetings for the native DiCoW bench (AMI Meeting Corpus, CC-BY-4.0).

  prepare-ami.py DOWNLOADS CORPORA

DOWNLOADS holds the mirror's files, checked below by their sha256 (the corpus
has no revision to pin): the manual annotations 1.6.2 unzipped in `ann/`, and
for each meeting the summed headsets (`Mix-Headset`) and the first microphone
of the table array (`Array1-01`), from
https://groups.inf.ed.ac.uk/ami/AMICorpusMirror/amicorpus/.
Writes CORPORA/ami-headset and CORPORA/ami-table, each meeting as the
SUMM-RE corpus is written (mix.pcm, reference.json with word times). Nothing
of it goes to the repository.

Reference: every word of the manual transcript, punctuation and vocal sounds
left out, cut words kept as written; a segment is one manual segment.
"""

from __future__ import annotations

import hashlib
import json
import re
import sys
import wave
import xml.etree.ElementTree as ET
from pathlib import Path

MEETINGS = ["EN2002a", "ES2004a", "IS1009a", "TS3003a"]
KINDS = {"ami-headset": "Mix-Headset", "ami-table": "Array1-01"}
LICENSE = "CC-BY-4.0 (AMI Meeting Corpus, manual annotations 1.6.2)"
NITE = "{http://nite.sourceforge.net/}"


def words_of(path: Path) -> dict[str, tuple[int, list | None]]:
    """Every element's place in the file, with [start, end, text] for a spoken word."""
    out = {}
    for i, w in enumerate(ET.parse(path).getroot()):
        spoken = w.tag == "w" and w.get("punc") != "true" and w.text and w.get("starttime") and w.get("endtime")
        out[w.get(NITE + "id")] = (i, [float(w.get("starttime")), float(w.get("endtime")), w.text.strip()] if spoken else None)
    return out


def segments_of(ann: Path, meeting: str) -> list[dict]:
    segments = []
    for path in sorted((ann / "segments").glob(f"{meeting}.*.segments.xml")):
        speaker = path.name.split(".")[1]
        words = words_of(ann / "words" / f"{meeting}.{speaker}.words.xml")
        ordered = [w for _, w in sorted(words.values(), key=lambda x: x[0])]
        for segment in ET.parse(path).getroot():
            for child in segment.findall(NITE + "child"):
                ids = re.findall(r"id\(([^)]+)\)", child.get("href"))
                first, last = words[ids[0]][0], words[ids[-1]][0]
                spoken = [w for w in ordered[first : last + 1] if w]
                if spoken:
                    segments.append(
                        {
                            "speaker": speaker,
                            "start": spoken[0][0],
                            "end": max(w[1] for w in spoken),
                            "text": " ".join(w[2] for w in spoken),
                            "words": spoken,
                        }
                    )
    return sorted(segments, key=lambda s: (s["start"], s["speaker"]))


def main() -> None:
    downloads, corpora = Path(sys.argv[1]), Path(sys.argv[2])
    pins = json.loads((Path(__file__).parent / "ami.sha256.json").read_text())
    for name, kind in KINDS.items():
        for meeting in MEETINGS:
            source = downloads / f"{meeting}.{kind}.wav"
            digest = hashlib.sha256(source.read_bytes()).hexdigest()
            if pins[source.name] != digest:
                raise SystemExit(f"{source.name} is not the pinned file")
            with wave.open(str(source)) as w:
                if (w.getframerate(), w.getnchannels(), w.getsampwidth()) != (16_000, 1, 2):
                    raise SystemExit(f"{source.name}: not PCM16 mono 16 kHz")
                pcm = w.readframes(w.getnframes())
            directory = corpora / name / meeting
            directory.mkdir(parents=True, exist_ok=True)
            (directory / "mix.pcm").write_bytes(pcm)
            segments = segments_of(downloads / "ann", meeting)
            reference = {
                "meeting": meeting,
                "license": LICENSE,
                "language": "en",
                "rate": 16_000,
                "durationMs": round(len(pcm) / 32),
                "mix": {"pcm": "mix.pcm", "sha256": hashlib.sha256(pcm).hexdigest(), "source": source.name},
                "segments": segments,
            }
            (directory / "reference.json").write_text(json.dumps(reference, ensure_ascii=False))
            print(
                f"{name} {meeting}: {len(pcm) / 32_000 / 60:.1f} min, {len({s['speaker'] for s in segments})} voices, "
                f"{sum(len(s['words']) for s in segments)} words"
            )


if __name__ == "__main__":
    main()
