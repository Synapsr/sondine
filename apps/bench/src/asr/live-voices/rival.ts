import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { splitAtVoices } from "../split-at-voices.ts";

// The simplest live « who is speaking »: the voices of speech.cpp's Sortformer
// and a plain engine's text, given to them three ways.
//   split  each Silero region cut where the main voice changes, each piece transcribed alone (ADR 062)
//   turns  each voice's own turns transcribed alone, those under 0.5 s apart joined: an overlap is heard twice
//   timed  each region transcribed whole, each token to the voice active at its middle (Parakeet only: Qwen3-ASR has no times)
//
//   node rival.ts SPEECH MODELS_DIR DIARIZER CORPUS OUT_DIR MODE ENGINE MEETING...
//
// MODE is the diarizer's streaming mode: `low_latency` hears only 1.04 s past
// a chunk's start, `offline` 30.4 s. ENGINE is parakeet or qwen3.
// OUT_DIR/{split,turns,timed}-MODE-ENGINE/MEETING.json; voices already in OUT_DIR/voices-MODE are kept. No text is printed.

const [speech, models, diarizer, corpus, out, mode, engine, ...meetings] = process.argv.slice(
  2,
) as [string, string, string, string, string, string, string, ...string[]];
const RATE = 16_000;
const PARAKEET = engine === "parakeet";
const WEIGHTS = join(
  models,
  PARAKEET ? "parakeet-tdt-0.6B-v3-F16.gguf" : "Qwen3-ASR-1.7B-Q8_0.gguf",
);
const ASR = [
  "asr",
  WEIGHTS,
  "--format",
  "json",
  ...(PARAKEET ? ["--timestamps"] : ["--language", "fr"]),
];
const SILERO = join(models, "silero-vad-309K-v6.2-F32.gguf");

interface Span {
  readonly start: number;
  readonly end: number;
}
interface Token extends Span {
  readonly text: string;
}

const call = (...args: string[]) =>
  execFileSync(speech, args, {
    encoding: "utf8",
    maxBuffer: 1 << 28,
    stdio: ["ignore", "pipe", "ignore"],
  })
    .trim()
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as unknown);

function wav(pcm: Buffer): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.byteLength, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.byteLength, 40);
  return Buffer.concat([header, pcm]);
}

const work = join(out, "pieces");

/** Parakeet on each span alone, with its tokens' times in the meeting. */
function transcribe(pcm: Buffer, spans: readonly Span[]) {
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const files = spans.map((span, i) => {
    const path = join(work, `${i}.wav`);
    writeFileSync(
      path,
      wav(pcm.subarray(Math.floor(span.start * RATE) * 2, Math.ceil(span.end * RATE) * 2)),
    );
    return path;
  });
  const results: { text: string; tokens: Token[] }[] = [];
  for (let i = 0; i < files.length; i += 200) {
    for (const answer of call(...ASR, ...files.slice(i, i + 200))) {
      const { text, tokens = [] } = answer as { text: string; tokens?: Token[] };
      const at = spans[results.length]?.start ?? 0;
      results.push({
        text,
        tokens: tokens.map((t) => ({ text: t.text, start: t.start + at, end: t.end + at })),
      });
    }
  }
  if (results.length !== spans.length) throw new Error("an answer is missing");
  rmSync(work, { recursive: true, force: true });
  return results;
}

const save = (name: string, meeting: string, value: unknown) => {
  mkdirSync(join(out, name), { recursive: true });
  writeFileSync(join(out, name, `${meeting}.json`), JSON.stringify(value));
};

for (const meeting of meetings) {
  const pcm = readFileSync(join(corpus, meeting, "mix.pcm"));
  const file = join(out, `${meeting}.wav`);
  mkdirSync(out, { recursive: true });
  writeFileSync(file, wav(pcm));
  const started = Date.now();
  const known = join(out, `voices-${mode}`, `${meeting}.json`);
  type Voices = { segments: { start: number; end: number; speaker: number | string }[] };
  const voices = existsSync(known)
    ? (JSON.parse(readFileSync(known, "utf8")) as Voices)
    : (call("diarize", diarizer, "--streaming-mode", mode, "--format", "json", file)[0] as Voices);
  const diarized = Date.now();
  const [{ regions }] = call("vad", SILERO, "--format", "json", file) as [{ regions: Span[] }];
  const turns = voices.segments.map((s) => ({ ...s, speaker: String(s.speaker) }));
  save(`voices-${mode}`, meeting, { segments: turns });

  const pieces = splitAtVoices(regions, turns, pcm.byteLength / 2 / RATE);
  save(`split-${mode}-${engine}`, meeting, {
    segments: transcribe(pcm, pieces).map(({ text }, i) => ({ ...pieces[i], text })),
  });

  const own: { speaker: string; start: number; end: number }[] = [];
  for (const speaker of new Set(turns.map((t) => t.speaker))) {
    let before: { speaker: string; start: number; end: number } | undefined;
    for (const turn of turns.filter((t) => t.speaker === speaker)) {
      // Joined while the whole stays under 10 s, the longest region Silero gives.
      if (before !== undefined && turn.start - before.end < 0.5 && turn.end - before.start < 10)
        before.end = turn.end;
      else own.push((before = { ...turn }));
    }
  }
  const padded = own
    .filter((t) => t.end - t.start >= 0.2)
    .map((t) => ({
      ...t,
      start: Math.max(0, t.start - 0.15),
      end: Math.min(pcm.byteLength / 2 / RATE, t.end + 0.15),
    }));
  save(`turns-${mode}-${engine}`, meeting, {
    segments: transcribe(pcm, padded).map(({ text }, i) => ({ ...padded[i], text })),
  });

  if (!PARAKEET) {
    rmSync(file);
    continue;
  }

  const segments: { speaker: string; start: number; end: number; text: string }[] = [];
  let last = "0";
  for (const { tokens } of transcribe(pcm, regions)) {
    // Whole words: a token that starts with a space opens one.
    const words: Token[] = [];
    for (const t of tokens) {
      const word = words.at(-1);
      if (word === undefined || t.text.startsWith(" ")) words.push(t);
      else words[words.length - 1] = { start: word.start, end: t.end, text: word.text + t.text };
    }
    let open = true;
    for (const word of words) {
      const middle = (word.start + word.end) / 2;
      const near = (t: Span) => Math.max(t.start - middle, middle - t.end, 0);
      // The voice of the word before while it still speaks, else the nearest one within a second.
      const held = turns.some((t) => t.speaker === last && near(t) === 0);
      if (!held) {
        const closest = turns.reduce((a, b) => (near(b) < near(a) ? b : a));
        if (near(closest) < 1) last = closest.speaker;
      }
      const segment = segments.at(-1);
      if (!open && segment?.speaker === last) {
        segment.end = word.end;
        segment.text += word.text;
      } else segments.push({ speaker: last, start: word.start, end: word.end, text: word.text });
      open = false;
    }
  }
  save(`timed-${mode}-${engine}`, meeting, { segments });
  rmSync(file);
  console.log(
    `${meeting} ${mode}: voices ${(diarized - started) / 1000} s, all ${(Date.now() - started) / 1000} s, ${regions.length} regions, ${pieces.length} pieces`,
  );
}
