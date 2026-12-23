"""Public French texts for the hyphens' measure (bench/results/hyphens-2026-12-23.md), one paragraph a line.

  prepare-hyphens.py DATA OUT

DATA holds what was downloaded, each in its folder:
  an/        the Assemblée nationale's debates of the 17th legislature, unzipped:
             https://data.assemblee-nationale.fr/static/openData/repository/17/vp/syceronbrut/syseron.xml.zip
             (Licence Ouverte 2.0), its xml/compteRendu/*.xml
  gutenberg/ pg<ID>.txt of Project Gutenberg's novels (public domain in France):
             5711 8907 6497 5250 13765 11131 9453 6739 2650 14155 800 13256 10746 11450 8561 7461
  dialogue/  the same for 16820 4559 20199 74861 75719 70612 71911 72023 73874 78223 79343 71635 78141 71293

Writes OUT/an-tune.txt, an-check.txt (every other debate), gutenberg-tune.txt,
gutenberg-check.txt (every other book) and dialogue-check.txt. Standard
library only. The texts stay outside the repository.
"""

from __future__ import annotations

import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path


def debates(data: Path, out: Path) -> None:
    files = sorted((data / "an/xml/compteRendu").glob("*.xml"))
    for split, parity in (("tune", 0), ("check", 1)):
        with open(out / f"an-{split}.txt", "w", encoding="utf-8") as lines:
            for file in files[parity::2]:
                for element in ET.parse(file).getroot().iter():
                    if element.tag.endswith("}texte"):
                        # Stage directions, « (Applaudissements.) », are not said.
                        text = " ".join(re.sub(r"\([^)]*\)", " ", "".join(element.itertext())).split())
                        if len(text.split()) >= 4:
                            lines.write(text + "\n")


def books(files: list[Path], path: Path) -> None:
    with open(path, "w", encoding="utf-8") as lines:
        for file in files:
            text = file.read_text("utf-8")
            body = text[text.find("\n", text.find("*** START")) : text.find("*** END")]
            for paragraph in re.split(r"\n\s*\n", body):
                paragraph = " ".join(paragraph.split())
                if len(paragraph.split()) >= 4:
                    lines.write(paragraph + "\n")


def main(data: Path, out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    debates(data, out)
    novels = sorted((data / "gutenberg").glob("pg*.txt"))
    books(novels[0::2], out / "gutenberg-tune.txt")
    books(novels[1::2], out / "gutenberg-check.txt")
    books(sorted((data / "dialogue").glob("pg*.txt")), out / "dialogue-check.txt")


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]))
