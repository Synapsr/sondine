import { frNormTokens, phoneticKey, removeEcho, type EchoSegment } from "@sondine/core";
import { createEnvelopeDetector, createSelfEchoDetector, envelopeOf } from "@sondine/engines";
import { FAR, hear, NEAR, random, speechLike, SYNTHETIC_RATE } from "@sondine/engines/synthetic";
import { echoInput } from "@sondine/engines/self-echo-synthetic";
import type { PerfCase } from "./measure.ts";

// The pure code that runs after a recording: echo removal, text
// normalization, phonetic keys, the self-echo and same-moment detectors.

const WORDS =
  "on se voit demain à dix heures oui d'accord euh alors bon le projet avance très bien merci 12 € 3,5 % l'équipe était là hier".split(
    " ",
  );

function pick<T>(rand: () => number, list: readonly T[]): T {
  const value = list[Math.floor(rand() * list.length)];
  if (value === undefined) throw new Error("empty list");
  return value;
}

function segment(
  trackRunId: number,
  startMs: number,
  words: readonly string[],
  rand: () => number,
): EchoSegment {
  let text = "";
  let atMs = 0;
  const timings = words.map((word) => {
    const charStart = text.length === 0 ? 0 : text.length + 1;
    text = text.length === 0 ? word : `${text} ${word}`;
    const length = 150 + Math.floor(rand() * 350);
    const timing = {
      charStart,
      charEnd: charStart + word.length,
      startMs: atMs,
      endMs: atMs + length,
    };
    atMs += length + Math.floor(rand() * 120);
    return timing;
  });
  return {
    trackRunId,
    sampleStart: startMs * 16,
    sampleEnd: (startMs + atMs) * 16,
    startMs,
    endMs: startMs + atMs,
    text,
    words: timings,
  };
}

const minutes = (n: number) => Math.round(n * 60 * SYNTHETIC_RATE);

/** A call of `turns` turns: the other side on the system track, most of it heard back by the microphone. */
function call(turns: number): EchoSegment[] {
  const rand = random(7);
  const out: EchoSegment[] = [];
  let atMs = 0;
  for (let turn = 0; turn < turns; turn++) {
    const words = Array.from({ length: 4 + Math.floor(rand() * 14) }, () => pick(rand, WORDS));
    out.push(segment(2, atMs, words, rand));
    if (rand() < 0.7) out.push(segment(1, atMs + 80 + Math.floor(rand() * 300), words, rand));
    else
      out.push(
        segment(
          1,
          atMs + 2_000,
          Array.from({ length: 6 }, () => pick(rand, WORDS)),
          rand,
        ),
      );
    atMs += 3_000 + Math.floor(rand() * 3_000);
  }
  return out.toSorted((a, b) => a.startMs - b.startMs);
}

export const ALGORITHM_CASES: readonly PerfCase[] = [
  {
    name: "removeEcho, a 200-turn call",
    prepare: () => {
      const segments = call(200);
      const tracks = { heard: new Set([1]), played: new Set([2]) };
      return () => removeEcho(segments, tracks);
    },
  },
  {
    name: "frNormTokens, 2 000 sentences, diacritics stripped",
    prepare: () => {
      const rand = random(3);
      const texts = Array.from({ length: 2_000 }, () =>
        Array.from({ length: 12 }, () => pick(rand, WORDS)).join(" "),
      );
      return () => texts.map((text) => frNormTokens(text, { diacritics: "strip" }));
    },
  },
  {
    name: "phoneticKey, 20 000 words (500 distinct)",
    prepare: () => {
      const rand = random(5);
      const distinct = Array.from({ length: 500 }, () =>
        Array.from({ length: 4 + Math.floor(rand() * 6) }, () =>
          pick(rand, [..."abcdefghilmnoprstuvz"]),
        ).join(""),
      );
      const words = Array.from({ length: 20_000 }, () => pick(rand, distinct));
      return () => words.map((word) => phoneticKey(word));
    },
  },
  {
    name: "self-echo detect, 60 s of playback",
    prepare: () => {
      const detector = createSelfEchoDetector();
      const input = echoInput({ seconds: 60, playbackSeed: 3, lagMs: 160, echoGainDb: -12 });
      return () => detector.detect(input);
    },
  },
  {
    name: "same-moment detect, 3 min against 2.5 min",
    prepare: () => {
      const detector = createEnvelopeDetector();
      const startMs = Date.UTC(2026, 10, 13, 9, 0, 0);
      const room = speechLike(1, 3 * 60 + 2);
      const mac = envelopeOf(startMs, hear(room, 0, minutes(3), { seed: 11, ...FAR }));
      const phone = envelopeOf(
        startMs + 30_000,
        hear(room, minutes(0.5), minutes(2.5), { seed: 12, ...NEAR, driftPpm: 40 }),
      );
      return () => detector.detect(phone, mac, { expectedOffsetMs: 0, toleranceMs: 120_000 });
    },
  },
];
