"""Clips with a reference that keeps its case and punctuation, for DiCoW's readability.

  prepare-readable.py fleurs DOWNLOADS OUT [--tune-minutes 6] [--check-minutes 25]
  prepare-readable.py icsi DOWNLOADS OUT

fleurs  google/fleurs (CC-BY-4.0), DOWNLOADS/<lang>/{dev,test}.{tsv,tar.gz}: read
        sentences, laid end to end as a conversation of two voices of about
        75 s (0.6 s of silence between turns), one voice after the other. The
        development part tunes, the test part checks. A sentence is kept when
        its raw transcription starts with a capital, ends with a mark and
        holds no digit; one reading per sentence, in the file's order.
icsi    ICSI Meeting Corpus (CC BY 4.0), DOWNLOADS/orig (the original .mrt
        transcripts, cased and punctuated) and DOWNLOADS/<meeting>.wav (the
        summed headsets): minutes 3 to 15 of one meeting to tune, three to check.

Each clip is OUT/<part>/<name>.pcm (16 kHz mono PCM16) and <name>.json: its
language, the reference segments, and the turns DiCoW is given (for fleurs the
reference's own; for icsi the diarizer's, added by the run). Nothing of it goes
to the repository.
"""

from __future__ import annotations

import argparse
import io
import json
import re
import tarfile
import wave
import xml.etree.ElementTree as ET
from pathlib import Path

import numpy as np

RATE = 16_000
LANGUAGES = {"en_us": "en", "fr_fr": "fr", "de_de": "de", "es_419": "es", "it_it": "it"}
ICSI = {"tune": ["Bmr021"], "check": ["Bmr013", "Bmr018", "Bro021"]}
ICSI_SPAN = (180.0, 900.0)


def write(folder: Path, name: str, samples: np.ndarray, clip: dict) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    (folder / f"{name}.pcm").write_bytes(samples.astype("<i2").tobytes())
    (folder / f"{name}.json").write_text(json.dumps(clip, ensure_ascii=False))


def read_wave(data: bytes) -> np.ndarray:
    import soundfile

    samples, rate = soundfile.read(io.BytesIO(data), dtype="float32")
    assert rate == RATE and samples.ndim == 1
    return np.clip(np.round(samples * 32768), -32768, 32767).astype(np.int16)


def fleurs(downloads: Path, out: Path, minutes: dict[str, float]) -> None:
    gap = np.zeros(int(0.6 * RATE), np.int16)
    for folder, language in LANGUAGES.items():
        for part, source in (("tune", "dev"), ("check", "test")):
            rows, seen, total = {}, set(), 0.0
            for line in (downloads / folder / f"{source}.tsv").read_text().splitlines():
                key, file, raw, *_ = line.split("\t")
                samples = int(line.split("\t")[5])
                raw = " ".join(raw.split())
                first = next((c for c in raw if c.isalpha()), "a")
                if key in seen or total >= minutes[part] * 60:
                    continue
                if not first.isupper() or raw.rstrip("\"»”'")[-1] not in ".?!" or re.search(r"\d", raw):
                    continue
                seen.add(key)
                rows[file] = raw
                total += samples / RATE
            audio = {}
            with tarfile.open(downloads / folder / f"{source}.tar.gz") as tar:
                for member in tar:
                    file = Path(member.name).name
                    if file in rows:
                        audio[file] = read_wave(tar.extractfile(member).read())
            clip, segments, n, at = [gap], [], len(gap), 0
            pending = list(rows.items())
            for i, (file, raw) in enumerate(pending):
                a = audio[file]
                segments.append({"speaker": len(segments) % 2, "start": n / RATE, "end": (n + len(a)) / RATE, "text": raw})
                clip += [a, gap]
                n += len(a) + len(gap)
                if n / RATE >= 65 or i == len(pending) - 1:
                    turns = [[s["speaker"], round(s["start"], 3), round(s["end"], 3)] for s in segments]
                    write(out / f"fleurs-{part}", f"{language}-{at:02d}", np.concatenate(clip), {"lang": language, "turns": turns, "segments": segments})
                    clip, segments, n, at = [gap], [], len(gap), at + 1
            print(f"fleurs {part} {language}: {len(rows)} sentences, {total / 60:.1f} min, {at} clips", flush=True)


def icsi_text(element: ET.Element) -> str:
    """What a segment says, as written: comments and sounds out, « O_K » as OK, cut words' dashes out."""
    parts = [element.text or ""]
    for child in element:
        if child.tag not in ("Comment", "VocalSound", "NonVocalSound", "Pause"):
            parts.append(icsi_text(child))
        parts.append(child.tail or "")
    text = re.sub(r"(?<=\w)_(?=\w)", "", " ".join(parts))
    text = re.sub(r"\s-+(?=\s|$)|\w+-(?=\s|$)", " ", text)
    return " ".join(re.sub(r"\s+([,.?!])", r"\1", " ".join(text.split())).split())


def icsi(downloads: Path, out: Path) -> None:
    a, b = ICSI_SPAN
    for part, meetings in ICSI.items():
        for meeting in meetings:
            with wave.open(str(downloads / f"{meeting}.wav")) as w:
                assert w.getframerate() == RATE and w.getnchannels() == 1 and w.getsampwidth() == 2
                w.setpos(int(a * RATE))
                samples = np.frombuffer(w.readframes(int((b - a) * RATE)), "<i2")
            segments = []
            for s in ET.parse(downloads / "orig" / "transcripts" / f"{meeting}.mrt").getroot().iter("Segment"):
                start, end, text = float(s.get("StartTime")), float(s.get("EndTime")), icsi_text(s)
                if s.get("Participant") and re.search(r"\w", text) and start >= a and end <= b:
                    segments.append({"speaker": s.get("Participant"), "start": start - a, "end": end - a, "text": text})
            write(out / f"icsi-{part}", f"en-{meeting}", samples, {"lang": "en", "segments": segments})
            print(f"icsi {part} {meeting}: {len(segments)} segments", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("corpus", choices=["fleurs", "icsi"])
    parser.add_argument("downloads", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--tune-minutes", type=float, default=6)
    parser.add_argument("--check-minutes", type=float, default=25)
    args = parser.parse_args()
    if args.corpus == "fleurs":
        fleurs(args.downloads, args.out, {"tune": args.tune_minutes, "check": args.check_minutes})
    else:
        icsi(args.downloads, args.out)


if __name__ == "__main__":
    main()
