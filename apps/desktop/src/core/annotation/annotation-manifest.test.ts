import type { AnnotationRow } from "@sondine/db";
import { describe, expect, it } from "vitest";
import { annotationView } from "./annotation-manifest";

const row = (
  segments: { file: string; kind: string; startMs: number; durationMs: number }[],
): AnnotationRow => ({
  itemId: 5,
  startUs: 0,
  endUs: 130_000_000,
  manifest: JSON.stringify({
    formatVersion: 1,
    annotation: { keyframes: [], contactSheet: "", videoSegments: segments, marks: [] },
  }),
  record: "{}",
  filmExpiredAtMs: null,
  removedAtMs: null,
  wallStartMs: null,
  files: [],
});

describe("an annotation's moments (ADR 065)", () => {
  it("are a call's captures, in time order", () => {
    const view = annotationView(
      5,
      row([
        { file: "../annotation-001-m02.mp4", kind: "filmed", startMs: 60_000, durationMs: 10_000 },
        { file: "../annotation-001-m01.mp4", kind: "filmed", startMs: 0, durationMs: 12_000 },
        { file: "../annotation-001-m03.mp4", kind: "filmed", startMs: 120_000, durationMs: 10_000 },
      ]),
    );
    expect(view?.moments).toEqual([
      { startMs: 0, durationMs: 12_000 },
      { startMs: 60_000, durationMs: 10_000 },
      { startMs: 120_000, durationMs: 10_000 },
    ]);
  });

  it("leave an older annotation as it was: its buffer piece is no moment", () => {
    const view = annotationView(
      5,
      row([
        { file: "../piece-002.mp4", kind: "buffer", startMs: -8_000, durationMs: 8_000 },
        { file: "../piece-001.mp4", kind: "filmed", startMs: 0, durationMs: 18_000 },
      ]),
    );
    expect(view?.moments).toEqual([{ startMs: 0, durationMs: 18_000 }]);
  });
});
