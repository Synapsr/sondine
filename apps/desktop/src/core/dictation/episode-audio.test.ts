import type { AnalysisRegion } from "@sondine/db";
import { describe, expect, it } from "vitest";
import { dictationStretches } from "./episode-audio";

// « Refaire » and « Transcrire » read a dictation's microphone from its
// episode (ADR 056). Sondine listens all day: the microphone's run stays open
// for hours, so a dictation's region ends where its speech ended, not where
// the run will.

const region = (patch: Partial<AnalysisRegion>): AnalysisRegion => ({
  regionId: 1,
  trackRunId: 7,
  trackKey: "input:built-in",
  sourceKind: "input",
  sampleRate: 16_000,
  sampleStart: 160_000,
  sampleEnd: 464_000,
  sliceStart: 160_000,
  sliceEnd: null,
  wallStartMs: 0,
  runStartedWallMs: 0,
  runState: "open",
  runSampleEnd: null,
  ...patch,
});

describe("a dictation's audio, from its episode", () => {
  it("ends where its speech ended while the microphone's run is still open", () => {
    // 19 s said, the run open since yesterday: 0 samples before.
    expect(dictationStretches([region({})])).toEqual([
      { trackRunId: 7, sampleStart: 160_000, sampleEnd: 464_000 },
    ]);
  });

  it("keeps a slice's own end, and the microphone only", () => {
    expect(
      dictationStretches([
        region({ sliceStart: 200_000, sliceEnd: 300_000 }),
        region({ trackKey: "system:out", sourceKind: "system" }),
      ]),
    ).toEqual([{ trackRunId: 7, sampleStart: 200_000, sampleEnd: 300_000 }]);
  });

  it("leaves out speech still going on: nothing ends it yet", () => {
    expect(dictationStretches([region({ sampleEnd: null })])).toEqual([]);
  });
});
