import { describe, it } from "vitest";
import { confidenceLabel, longDate, rateLabel } from "./labels";
import { formatClock } from "./time";

// Opt-in: SONDINE_BENCH=1 pnpm --filter @sondine/desktop exec vitest run src/renderer/lib/labels-bench.test.ts
// The labels a long transcript, a day or a person's page write by the
// thousand: a clock per turn, a confidence per voice, a date per day.

const enabled = import.meta.env["SONDINE_BENCH"] === "1";

function time(fn: () => unknown, runs = 30): { medianMs: number; p95Ms: number } {
  for (let warm = 0; warm < 3; warm++) fn();
  const samples: number[] = [];
  for (let index = 0; index < runs; index++) {
    const start = performance.now();
    fn();
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  const pick = (q: number) =>
    Number((samples[Math.floor(q * (samples.length - 1))] ?? 0).toFixed(2));
  return { medianMs: pick(0.5), p95Ms: pick(0.95) };
}

describe.runIf(enabled)("labels", () => {
  it("measures 2 000 calls of each", () => {
    const at = Date.UTC(2026, 11, 4, 9, 0, 0);
    console.log(
      "formatClock ×2000",
      time(() => {
        for (let i = 0; i < 2_000; i++) formatClock(at + i * 61_000, "fr");
      }),
    );
    console.log(
      "confidenceLabel ×2000",
      time(() => {
        for (let i = 0; i < 2_000; i++) confidenceLabel((i % 1_000) / 1_000);
      }),
    );
    console.log(
      "longDate ×2000",
      time(() => {
        for (let i = 0; i < 2_000; i++)
          longDate(`2026-11-${String((i % 28) + 1).padStart(2, "0")}`, "2026-12-04");
      }),
    );
    console.log(
      "rateLabel ×2000",
      time(() => {
        for (let i = 0; i < 2_000; i++) rateLabel(0.5 + (i % 8) * 0.25);
      }),
    );
  });
});
