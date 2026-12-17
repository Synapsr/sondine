import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { golden } from "../testing/golden";
import { pick, random } from "../testing/random";
import { removeEcho, type EchoSegment } from "./echo";

// removeEcho's matching was rewritten for speed: what it keeps and takes
// out must not change. The digests were made by the code before it.

const MIC = 1;
const SYSTEM = 2;
const APP = 3;
const WORDS =
  "on se voit demain à dix heures oui d'accord euh alors bon le projet avance très bien merci 12 € 3,5 % n° 4 l'équipe était là hier".split(
    " ",
  );

function segment(
  trackRunId: number,
  startMs: number,
  words: readonly string[],
  rand: () => number,
  timed: boolean,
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
    words: timed ? timings : null,
  };
}

function conversation(seed: number): { segments: EchoSegment[]; knownMs: [number, number] | null } {
  const rand = random(seed);
  const segments: EchoSegment[] = [];
  let atMs = 1_000;
  for (let turn = 0; turn < 40; turn++) {
    const words = Array.from({ length: 2 + Math.floor(rand() * 12) }, () => pick(rand, WORDS));
    const played = segment(rand() < 0.8 ? SYSTEM : APP, atMs, words, rand, rand() < 0.9);
    segments.push(played);
    const roll = rand();
    if (roll < 0.6) {
      // The microphone hears it back, a little late, a word or two misheard, the user over it.
      const heard = words.map((word) => (rand() < 0.1 ? pick(rand, WORDS) : word));
      if (rand() < 0.4) heard.splice(Math.floor(rand() * heard.length), 0, "oui", "attends");
      segments.push(segment(MIC, atMs + 60 + Math.floor(rand() * 500), heard, rand, rand() < 0.85));
    } else if (roll < 0.8) {
      const own = Array.from({ length: 1 + Math.floor(rand() * 8) }, () => pick(rand, WORDS));
      segments.push(segment(MIC, atMs + Math.floor(rand() * 2_000), own, rand, true));
    }
    atMs += 1_500 + Math.floor(rand() * 4_000);
  }
  const knownMs: [number, number] | null = rand() < 0.5 ? null : [5_000, 25_000];
  return { segments: segments.toSorted((a, b) => a.startMs - b.startMs), knownMs };
}

function cases(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (let seed = 1; seed <= 40; seed++) {
    const { segments, knownMs } = conversation(seed);
    const known =
      knownMs === null
        ? []
        : [{ trackRunId: MIC, sampleStart: knownMs[0] * 16, sampleEnd: knownMs[1] * 16 }];
    out[`conversation ${seed}`] = removeEcho(segments, {
      heard: new Set([MIC]),
      played: new Set([SYSTEM, APP]),
      known,
    });
  }
  // Words out of the text's order (no engine gives them so, nothing forbids it).
  for (let seed = 41; seed <= 50; seed++) {
    const { segments } = conversation(seed);
    const shuffled = segments.map((one, index) =>
      index % 2 === 0 && one.words !== null && one.words !== undefined
        ? { ...one, words: one.words.toReversed() }
        : one,
    );
    out[`conversation ${seed}, words reversed`] = removeEcho(shuffled, {
      heard: new Set([MIC]),
      played: new Set([SYSTEM, APP]),
    });
  }
  const words = [
    { charStart: 0, charEnd: 6, startMs: 0, endMs: 200 },
    { charStart: 6, charEnd: 11, startMs: 200, endMs: 400 },
    { charStart: 11, charEnd: 17, startMs: 400, endMs: 600 },
  ];
  const at = (trackRunId: number, startMs: number, list: typeof words): EchoSegment => ({
    trackRunId,
    sampleStart: startMs * 16,
    sampleEnd: (startMs + 600) * 16,
    startMs,
    endMs: startMs + 600,
    text: " alpha beta gamma",
    words: list,
  });
  out["the microphone's words listed backwards"] = removeEcho(
    [at(SYSTEM, 0, words), at(MIC, 100, words.toReversed())],
    { heard: new Set([MIC]), played: new Set([SYSTEM, APP]) },
  );
  return out;
}

// Every case of the golden file: about 0.1 s on a quiet Mac, up to 4 s on a busy CI runner.
describe("removeEcho", { timeout: 20_000 }, () => {
  it("keeps and takes out the same words as before its rewrite", () => {
    const { want, got } = golden(join(import.meta.dirname, "echo-equivalence.golden.json"), cases);
    expect(got).toEqual(want);
  });
});
