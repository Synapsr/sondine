"""A meeting of the AMI corpus (CC BY 4.0) as the live-voices scripts read one: its far microphone and who said what.

  ami.py WORDS_DIR MEETING FAR.wav OUT_DIR

WORDS_DIR is the `words/` folder of the manual annotations (1.6.2). Writes OUT_DIR/MEETING/mix.pcm and reference.json.
"""

import json
import sys
import wave
import xml.etree.ElementTree as ET
from pathlib import Path

PAUSE = 1.0  # seconds of silence between two segments of a speaker


def main():
    words_dir, meeting, far, out = Path(sys.argv[1]), sys.argv[2], sys.argv[3], Path(sys.argv[4]) / sys.argv[2]
    segments = []
    for file in sorted(words_dir.glob(f"{meeting}.*.words.xml")):
        speaker, words = file.name.split(".")[1], []
        for w in ET.parse(file).getroot().iter("w"):
            if w.get("punc") == "true" or not (w.text or "").strip() or w.get("starttime") is None or w.get("endtime") is None:
                continue
            words.append([float(w.get("starttime")), float(w.get("endtime")), w.text.strip()])
        group = []
        for word in [*sorted(words), None]:
            if group and (word is None or word[0] - group[-1][1] > PAUSE):
                segments.append({"speaker": speaker, "start": group[0][0], "end": group[-1][1],
                                 "text": " ".join(w[2] for w in group), "words": group})
                group = []
            if word is not None:
                group.append(word)
    out.mkdir(parents=True, exist_ok=True)
    with wave.open(far) as sound:
        assert (sound.getframerate(), sound.getnchannels(), sound.getsampwidth()) == (16000, 1, 2), "16 kHz mono PCM16"
        (out / "mix.pcm").write_bytes(sound.readframes(sound.getnframes()))
        seconds = sound.getnframes() / 16000
    segments.sort(key=lambda s: s["start"])
    (out / "reference.json").write_text(json.dumps({"meeting": meeting, "license": "CC-BY-4.0", "segments": segments}))
    print(json.dumps({"meeting": meeting, "minutes": round(seconds / 60, 1), "speakers": len({s["speaker"] for s in segments}),
                      "words": sum(len(s["words"]) for s in segments)}))


if __name__ == "__main__":
    main()
