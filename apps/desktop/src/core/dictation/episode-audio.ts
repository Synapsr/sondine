import type { AnalysisRegion } from "@sondine/db";

// A dictation's microphone, from its episode (ADR 056), for « Refaire » and
// « Transcrire ». Sondine listens all day: the microphone's run stays open for
// hours, so each stretch ends where its slice or its speech ended, as the
// analysis reads it, never where the run will.

export interface DictationStretch {
  readonly trackRunId: number;
  readonly sampleStart: number;
  readonly sampleEnd: number;
}

/** The microphone's stretches of an episode, in order; speech still going on has no end yet. */
export function dictationStretches(regions: readonly AnalysisRegion[]): DictationStretch[] {
  return regions.flatMap((region) => {
    if (!region.trackKey.startsWith("input:")) return [];
    const sampleEnd = region.sliceEnd ?? region.sampleEnd;
    if (sampleEnd === null || sampleEnd <= region.sliceStart) return [];
    return [{ trackRunId: region.trackRunId, sampleStart: region.sliceStart, sampleEnd }];
  });
}
