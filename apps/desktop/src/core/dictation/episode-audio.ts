import type { AnalysisRegion } from "@sondine/db";

// A dictation's microphone, from its episode (ADR 056), for « Refaire » and
// « Transcrire ». Sondine listens all day: the microphone's run stays open for
// hours, so each stretch ends where its slice or its speech ended, as the
// analysis reads it, never where the run will. A dictation said during a
// pause has a run of its own (`phone:<uid>`, amended 2026-12-10): all of it.

export interface DictationStretch {
  readonly trackRunId: number;
  readonly sampleStart: number;
  readonly sampleEnd: number;
}

/**
 * The microphone's stretches of an episode, in order; speech still going on
 * has no end yet. `part`: only what was said over that wall span, one
 * dictation of several in the episode (its row in the history).
 */
export function dictationStretches(
  regions: readonly AnalysisRegion[],
  part?: { readonly fromMs: number; readonly toMs: number },
): DictationStretch[] {
  return regions.flatMap((region) => {
    if (!region.trackKey.startsWith("input:") && !region.trackKey.startsWith("phone:")) return [];
    const end = region.sliceEnd ?? region.sampleEnd;
    if (end === null) return [];
    // The region's own clock: its first sample was heard at `wallStartMs`.
    const sampleAt = (ms: number) =>
      region.sampleStart + Math.round(((ms - region.wallStartMs) * region.sampleRate) / 1000);
    const sampleStart =
      part === undefined ? region.sliceStart : Math.max(region.sliceStart, sampleAt(part.fromMs));
    const sampleEnd = part === undefined ? end : Math.min(end, sampleAt(part.toMs));
    if (sampleEnd <= sampleStart) return [];
    return [{ trackRunId: region.trackRunId, sampleStart, sampleEnd }];
  });
}
