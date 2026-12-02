import { SAMPLE_RATE } from "@sondine/protocol";
import type { Extent } from "../analysis/requests";
import type { EpisodeTimeline, TrackGains } from "./episode-wav";
import type { ReadTrackAudio } from "./track-audio";

// Playback level matching (ADR 054). Each track's speech level is measured
// on its VAD speech spans only (never the noise between them), then the
// track gets the gain that brings it to a common target, capped so a quiet
// microphone's hiss is not raised with it. A call's microphone without the
// far voice (ADR 055) may go higher: the leak a raise would double is gone.
// Measured once per plan, from at
// most `budgetSamples` of each track's speech spread over the episode;
// nothing stored changes, and the gains only scale what playback mixes.

export interface LevelMatchOptions {
  /** The speech level every track is brought to. */
  readonly targetDbfs: number;
  /** The most a track is raised. */
  readonly maxBoostDb: number;
  /** The most a track is lowered. */
  readonly maxCutDb: number;
  /** A raised track's quiet frames (its floor) stay under this. */
  readonly floorCeilingDbfs: number;
  /** The same two for a microphone the canceller took the far voice out of (ADR 055). */
  readonly cancelledMaxBoostDb: number;
  readonly cancelledFloorCeilingDbfs: number;
  /** The most speech read per track; longer speech is sampled evenly. */
  readonly budgetSamples: number;
  /** The length of each sampled window, when speech is sampled. */
  readonly windowSamples: number;
}

export const LEVEL_MATCH: LevelMatchOptions = {
  targetDbfs: -23,
  maxBoostDb: 18,
  maxCutDb: 12,
  floorCeilingDbfs: -48,
  // Téo's call: +25.8 dB brought his voice to the far voice's, its hiss at -40.7 dBFS.
  cancelledMaxBoostDb: 30,
  cancelledFloorCeilingDbfs: -40,
  budgetSamples: 60 * SAMPLE_RATE,
  windowSamples: SAMPLE_RATE,
};

/** 20 ms: the frame a level is measured on. */
const FRAME_SAMPLES = SAMPLE_RATE / 50;
/** Fewer speech frames than this (2 s) measure nothing: the track plays as recorded. */
const MIN_FRAMES = 100;
/** Frames quieter than this are digital silence (missing audio, a muted tap). */
const ABSOLUTE_GATE_DBFS = -70;
/** Frames this far under the ungated level are pauses inside a span, not speech. */
const RELATIVE_GATE_DB = 10;
/** The floor: this quantile of the frames inside the speech spans. */
const FLOOR_QUANTILE = 0.1;

export interface TrackLevel {
  readonly trackKey: string;
  /** Gated speech level; null when too little speech was heard. */
  readonly speechDbfs: number | null;
  /** The quietest tenth of the speech spans' frames; null like `speechDbfs`. */
  readonly floorDbfs: number | null;
  /** The gain applied at playback; 0 when nothing was measured. */
  readonly gainDb: number;
  /** Samples read to measure it. */
  readonly measuredSamples: number;
}

export interface LevelMatch {
  readonly tracks: readonly TrackLevel[];
  readonly gains: TrackGains;
}

const FULL_SCALE_POWER = 32_768 * 32_768;
const toDb = (power: number) => 10 * Math.log10(power);

/** Measures every track of the timeline and gives each run its gain. */
export function matchLevels(
  timeline: EpisodeTimeline,
  read: ReadTrackAudio,
  options: LevelMatchOptions = LEVEL_MATCH,
): LevelMatch {
  const gains = new Map<number, number>();
  const tracks = timeline.tracks.map((track): TrackLevel => {
    const windows = sampleSpeech(track.speech, options.budgetSamples, options.windowSamples);
    const powers: number[] = [];
    let measuredSamples = 0;
    for (const window of windows) {
      const audio = read(window);
      measuredSamples += audio.samples.length;
      framePowers(audio.samples, powers);
    }
    const level = speechLevel(powers);
    const gainDb = level === null ? 0 : gainFor(level, options, track.cancelled);
    if (gainDb !== 0) {
      for (const run of track.trackRunIds) gains.set(run, 10 ** (gainDb / 20));
    }
    return {
      trackKey: track.trackKey,
      speechDbfs: level?.speechDbfs ?? null,
      floorDbfs: level?.floorDbfs ?? null,
      gainDb,
      measuredSamples,
    };
  });
  return { tracks, gains };
}

function gainFor(
  level: { readonly speechDbfs: number; readonly floorDbfs: number },
  options: LevelMatchOptions,
  cancelled: boolean,
): number {
  const wanted = options.targetDbfs - level.speechDbfs;
  const [maxBoost, floorCeiling] = cancelled
    ? [options.cancelledMaxBoostDb, options.cancelledFloorCeilingDbfs]
    : [options.maxBoostDb, options.floorCeilingDbfs];
  const ceiling = Math.max(0, Math.min(maxBoost, floorCeiling - level.floorDbfs));
  const gain = Math.max(-options.maxCutDb, Math.min(ceiling, wanted));
  // A tenth of a dB is inaudible; rounding keeps the gain stable as an open episode grows.
  return Math.round(gain * 10) / 10;
}

/**
 * The speech spans to read: all of them within the budget, else
 * `budget / window` windows at an even stride through the speech, so a
 * long episode is measured from its whole length at a fixed cost.
 */
export function sampleSpeech(
  speech: readonly Extent[],
  budgetSamples: number,
  windowSamples: number,
): Extent[] {
  const spans = speech.filter((span) => span.sampleEnd > span.sampleStart);
  const total = spans.reduce((sum, span) => sum + span.sampleEnd - span.sampleStart, 0);
  if (total <= budgetSamples) return spans;
  const count = Math.max(1, Math.floor(budgetSamples / windowSamples));
  const stride = total / count;
  const windows: Extent[] = [];
  let spanIndex = 0;
  let spanBase = 0;
  for (let k = 0; k < count; k++) {
    const at = Math.floor(k * stride);
    let span = spans[spanIndex];
    while (span !== undefined && at >= spanBase + span.sampleEnd - span.sampleStart) {
      spanBase += span.sampleEnd - span.sampleStart;
      spanIndex += 1;
      span = spans[spanIndex];
    }
    if (span === undefined) break;
    const sampleStart = span.sampleStart + at - spanBase;
    windows.push({
      trackRunId: span.trackRunId,
      sampleStart,
      sampleEnd: Math.min(span.sampleEnd, sampleStart + windowSamples),
    });
  }
  return windows;
}

/** Appends the mean power (full scale = 1) of each whole frame. */
export function framePowers(samples: Int16Array, into: number[]): void {
  for (let start = 0; start + FRAME_SAMPLES <= samples.length; start += FRAME_SAMPLES) {
    let energy = 0;
    for (let i = start; i < start + FRAME_SAMPLES; i++) {
      const value = samples[i] ?? 0;
      energy += value * value;
    }
    into.push(energy / FRAME_SAMPLES / FULL_SCALE_POWER);
  }
}

/**
 * Gated speech level, as loudness meters gate (EBU R 128): frames under
 * the absolute gate are dropped, then those more than 10 dB under the mean
 * of the rest; the level is the mean power of what remains.
 */
export function speechLevel(
  powers: readonly number[],
): { readonly speechDbfs: number; readonly floorDbfs: number } | null {
  const absolute = 10 ** (ABSOLUTE_GATE_DBFS / 10);
  const heard = powers.filter((power) => power > absolute);
  if (heard.length < MIN_FRAMES) return null;
  const ungated = heard.reduce((sum, power) => sum + power, 0) / heard.length;
  const relative = ungated * 10 ** (-RELATIVE_GATE_DB / 10);
  const speech = heard.filter((power) => power >= relative);
  const level = speech.reduce((sum, power) => sum + power, 0) / speech.length;
  const sorted = heard.toSorted((a, b) => a - b);
  const floor = sorted[Math.floor(FLOOR_QUANTILE * (sorted.length - 1))] ?? absolute;
  return { speechDbfs: toDb(level), floorDbfs: toDb(floor) };
}
