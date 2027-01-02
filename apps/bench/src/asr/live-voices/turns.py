"""How a voice's segments are best joined into what the engine reads, and whether speech no turn holds is worth reading.

  turns.py SPEECH PARAKEET.gguf SILERO.gguf CORPUS SEGMENTS WORK MEETING ...

CORPUS holds MEETING/{mix.pcm, reference.json}; SEGMENTS holds MEETING.jsonl, the live diarizer's segments ({"type":
"segment", "start", "end", "voice"}). Each way of joining is read by the engine and scored as score.py does; what was
read is kept in WORK (outside the repository). Figures only: no text leaves this script.

  join G/L        a voice's segments under G s apart are one turn when nobody else spoke between, up to L s;
                  0.5/10 is the first rule: whoever speaks between
  + gaps N        also the speech the detector finds and no turn holds, from N s on, without a voice
  + gaps N, told  the same given to the voice of whoever speaks there in the reference: what the words are worth at best
"""

import array
import json
import logging
import subprocess
import sys
import wave
from pathlib import Path

import meeteval
import score

RATE = 16_000
PAD = 0.15
JOINS = [(0.5, 10), (1, 15), (1.5, 15), (2, 15), (2, 20), (3, 20), (3, 30)]
GAPS = [0.5, 1, 2]
GAPS_ON = (2, 15)


def write_wav(path: Path, pcm: bytes):
    with wave.open(str(path), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(RATE)
        out.writeframes(pcm)


def quietest(pcm: bytes, start: float, end: float) -> float:
    samples = array.array("h", pcm[int(start * RATE) * 2 : int(end * RATE) * 2])
    step = RATE // 10
    best = min(range(0, max(1, len(samples) - step), step // 2), key=lambda i: sum(x * x for x in samples[i : i + step : 2]))
    return start + (best + step / 2) / RATE


def turns(segments, pcm, gap, longest):
    done, growing = [], {}
    for start, end, voice in segments:
        turn = growing.get(voice)
        if turn is None:
            turn = growing[voice] = [start, end]
        else:
            alone = not any(v != voice and e > turn[1] and s < start for s, e, v in segments)
            pause = start - turn[1]
            if (pause < 0.5 and end - turn[0] < 10) or (alone and pause < gap and end - turn[0] < longest):
                turn[1] = max(turn[1], end)
            else:
                done.append((voice, *turn))
                turn = growing[voice] = [start, end]
        most = max(15, longest)
        while turn[1] - turn[0] > most:
            cut = quietest(pcm, turn[0] + most - 2, turn[0] + most)
            done.append((voice, turn[0], cut))
            turn = growing[voice] = [cut, turn[1]]
    done += [(voice, *turn) for voice, turn in growing.items()]
    return sorted((t for t in done if t[2] - t[1] >= 0.2), key=lambda t: t[1])


def gaps(speech, held, least):
    out = []
    for start, end in speech:
        at = start
        for s, e in [*sorted((s - PAD, e + PAD) for _, s, e in held if e + PAD > start and s - PAD < end), (end, end)]:
            if s - at >= least:
                out.append((None, at, s))
            at = max(at, e)
    return out


def teller(span, reference, held):
    def shared(segment, start, end):
        return max(0, min(segment["end"], end) - max(segment["start"], start))

    said = {}
    for segment in reference:
        said[segment["speaker"]] = said.get(segment["speaker"], 0) + shared(segment, span[1], span[2])
    who = max(said, key=said.get)
    if said[who] == 0:
        return None
    voices = {}
    for voice, start, end in held:
        voices[voice] = voices.get(voice, 0) + sum(shared(s, start, end) for s in reference if s["speaker"] == who)
    return max(voices, key=voices.get)


class Reader:
    """The engine, each piece of a meeting read alone and once."""

    def __init__(self, speech, model, work: Path, meeting: str, pcm: bytes):
        self.command, self.pcm, self.work = [speech, "asr", model, "--format", "json"], pcm, work
        self.file = work / f"{meeting}.json"
        self.known = json.loads(self.file.read_text()) if self.file.exists() else {}

    def read(self, pieces, pad=PAD):
        end = len(self.pcm) / 2 / RATE
        keys = [f"{max(0, s - pad):.3f}-{min(end, e + pad):.3f}" for _, s, e in pieces]
        missing = sorted({*keys} - self.known.keys())
        for i in range(0, len(missing), 200):
            files = []
            for at, key in enumerate(missing[i : i + 200]):
                start, stop = (int(float(x) * RATE) * 2 for x in key.split("-"))
                files.append(self.work / f"{at}.wav")
                write_wav(files[-1], self.pcm[start:stop])
            answer = subprocess.run([*self.command, *map(str, files)], capture_output=True, text=True, check=True)
            for key, line in zip(missing[i : i + 200], answer.stdout.strip().split("\n"), strict=True):
                self.known[key] = json.loads(line)["text"]
            self.file.write_text(json.dumps(self.known))
            for file in files:
                file.unlink()
        return [{"speaker": str(v), "start": s, "end": e, "text": self.known[k]} for (v, s, e), k in zip(pieces, keys)]


def main(speech, model, silero, corpus, segments, work, *meetings):
    logging.disable(logging.WARNING)
    work = Path(work)
    work.mkdir(parents=True, exist_ok=True)
    rates = {}
    for meeting in meetings:
        pcm = (Path(corpus) / meeting / "mix.pcm").read_bytes()
        reference = json.loads((Path(corpus) / meeting / "reference.json").read_text())["segments"]
        lines = map(json.loads, (Path(segments) / f"{meeting}.jsonl").read_text().splitlines())
        heard = sorted((d["start"], d["end"], d["voice"]) for d in lines if d["type"] == "segment")
        sound = work / f"{meeting}.wav"
        write_wav(sound, pcm)
        # The settings of Sondine's own detector.
        vad = ["--threshold", "0.5", "--min-speech-duration-ms", "250", "--min-silence-duration-ms", "800", "--speech-pad-ms", "0"]
        found = subprocess.run([speech, "vad", silero, "--format", "json", *vad, sound], capture_output=True, text=True, check=True)
        sound.unlink()
        regions = [(r["start"], r["end"]) for r in json.loads(found.stdout)["regions"]]
        reader, truth = Reader(speech, model, work, meeting, pcm), score.seglst(reference, meeting)

        def put(name, said):
            rates.setdefault(name, {}).update(meeteval.wer.tcpwer(truth, score.seglst(said, meeting), collar=5))

        for gap, longest in JOINS:
            held = turns(heard, pcm, gap, longest)
            said = reader.read(held)
            put(f"join {gap}/{longest}", said)
            if (gap, longest) != GAPS_ON:
                continue
            for least in GAPS:
                left = gaps(regions, held, least)
                found_there = reader.read(left, 0.3)
                put(f"join {gap}/{longest} + gaps {least}", said + found_there)
                told = [{**s, "speaker": str(teller(span, reference, held))} for s, span in zip(found_there, left)]
                put(f"join {gap}/{longest} + gaps {least}, told", said + told)
    for name, each in rates.items():
        print(json.dumps({"run": name, **score.rates(meeteval.wer.combine_error_rates(each))}))


if __name__ == "__main__":
    main(*sys.argv[1:])
