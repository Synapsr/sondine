import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { golden } from "../testing/golden.ts";
import { createEnvelopeDetector } from "./detector.ts";
import { EnvelopeBuilder, envelopeOf } from "./envelope.ts";
import { highPass } from "./features.ts";
import { correlate, fft, spectrum } from "./fft.ts";
import { FAR, hear, NEAR, NOISY, random, speechLike, SYNTHETIC_RATE } from "./synthetic.ts";

// The same-moment detector's arithmetic was rewritten for speed: its output
// must not move by one bit. The digests were made by the code before it.

const minutes = (n: number) => Math.round(n * 60 * SYNTHETIC_RATE);
const START_MS = Date.UTC(2026, 10, 13, 9, 0, 0);

function noise(seed: number, length: number, nanShare = 0): Float64Array {
  const rand = random(seed);
  return Float64Array.from({ length }, () => (rand() < nanShare ? Number.NaN : rand() * 2 - 1));
}

function cases(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const size of [1, 2, 8, 64, 1024, 4096]) {
    const re = noise(size, size);
    const im = noise(size + 1, size);
    fft(re, im);
    out[`fft forward ${size}`] = [re.slice(), im.slice()];
    fft(re, im, true);
    out[`fft round trip ${size}`] = [re, im];
  }
  for (const [length, size] of [
    [100, 256],
    [3000, 4096],
  ] as const) {
    out[`correlate ${length}/${size}`] = correlate(
      spectrum(noise(length, length), size),
      spectrum(noise(length + 7, length), size),
    );
  }
  for (const half of [1, 5, 50]) {
    for (const nanShare of [0, 0.1, 0.6]) {
      const db = Float32Array.from(
        noise(half * 13 + nanShare * 10, 5000, nanShare),
        (v) => v * 60 - 40,
      );
      out[`highPass ${half} ${nanShare}`] = highPass(db, half);
    }
  }
  for (const seed of [1, 2, 3]) {
    const rand = random(seed * 101);
    const length = 48_000;
    const builder = new EnvelopeBuilder(START_MS, length);
    for (let push = 0; push < 40; push++) {
      const offset = Math.floor(rand() * (length + 4000)) - 2000;
      const samples = Int16Array.from(
        { length: Math.floor(rand() * 3000) },
        () => Math.floor(rand() * 65_536) - 32_768,
      );
      builder.push(offset, samples);
    }
    out[`envelope pushes ${seed}`] = builder.finish();
  }
  const offGrid = new EnvelopeBuilder(START_MS, 960);
  offGrid.push(0.5, new Int16Array(320).fill(1000));
  offGrid.push(
    400.25,
    Int16Array.from({ length: 500 }, (_, i) => (i * 37) % 2000),
  );
  out["envelope pushes off the sample grid"] = offGrid.finish();
  const detector = createEnvelopeDetector();
  const pairs = [
    {
      room: 1,
      other: undefined,
      mac: { seed: 11, ...FAR },
      phone: { seed: 12, ...NEAR, driftPpm: 40 },
      from: 0.5,
      phoneMinutes: 2.5,
      clock: 73_400,
    },
    {
      room: 3,
      other: undefined,
      mac: { seed: 31, ...NOISY },
      phone: { seed: 32, ...NOISY, driftPpm: -20 },
      from: 0.2,
      phoneMinutes: 2.6,
      clock: -2_150,
    },
    {
      room: 4,
      other: 5,
      mac: { seed: 41, ...NEAR },
      phone: { seed: 42, ...NEAR },
      from: 0.3,
      phoneMinutes: 2.4,
      clock: 0,
    },
  ];
  for (const [index, pair] of pairs.entries()) {
    const total = 3 * 60 + 2;
    const room = speechLike(pair.room, total);
    const phoneRoom = pair.other === undefined ? room : speechLike(pair.other, total);
    const macPcm = hear(room, 0, minutes(3), pair.mac);
    const phonePcm = hear(phoneRoom, minutes(pair.from), minutes(pair.phoneMinutes), pair.phone);
    out[`detector pair ${index}`] = detector.detect(
      envelopeOf(START_MS + pair.from * 60_000 + pair.clock, phonePcm),
      envelopeOf(START_MS, macPcm),
      { expectedOffsetMs: 0, toleranceMs: 120_000 },
    );
  }
  return out;
}

describe("same-moment arithmetic", { timeout: 60_000 }, () => {
  it("gives the same output, bit for bit, as before its rewrite", () => {
    const { want, got } = golden(join(import.meta.dirname, "equivalence.golden.json"), cases);
    expect(got).toEqual(want);
  });
});
