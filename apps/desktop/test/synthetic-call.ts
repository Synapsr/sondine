import { random, speechLike } from "@sondine/engines/synthetic";
import type { EpisodeTimeline } from "../src/core/audio/episode-wav";
import { framePowers, speechLevel } from "../src/core/audio/level-match";
import type { ReadTrackAudio, TrackAudioRange } from "../src/core/audio/track-audio";

// A call taken on the Mac, made up here (no recording): the far voice comes
// from the call's tap at the level the call app gives it, the user's voice
// from the built-in microphone, far quieter, with its hiss and the far voice
// leaking back from the speakers. The levels are those measured on a real
// FaceTime call (ADR 054): no audio of it is here.

export const RATE = 16_000;
export const MIC = 1;
export const TAP = 2;
/** The far voice's speech level on the tap. */
export const TAP_DBFS = -22;
/** The user's speech level on the built-in microphone. */
export const NEAR_DBFS = -49;
/** The far voice leaking into the microphone, under the tap. */
export const LEAK_DB = -29;
export const LEAK_MS = 15;
export const HISS_DBFS = -66;

export type Span = readonly [number, number];

export const db = (power: number) => 10 * Math.log10(power);
export const amplitude = (dbfs: number) => 10 ** (dbfs / 20);

/** Where `dry` speaks: 20 ms frames 40 dB under its loudest, closer than 300 ms merged. */
export function spansOf(dry: Float32Array): Span[] {
  const frame = 320;
  const energies: number[] = [];
  for (let at = 0; at + frame <= dry.length; at += frame) {
    let energy = 0;
    for (let i = at; i < at + frame; i++) energy += (dry[i] ?? 0) ** 2;
    energies.push(energy / frame);
  }
  const loudest = Math.max(...energies);
  const spans: [number, number][] = [];
  energies.forEach((energy, index) => {
    if (energy < loudest * 1e-4) return;
    const last = spans.at(-1);
    const from = index * frame;
    if (last !== undefined && from - last[1] < 0.3 * RATE) last[1] = from + frame;
    else spans.push([from, from + frame]);
  });
  return spans;
}

/** Speech level of `signal` over `spans`, as `matchLevels` measures it. */
export function levelOf(signal: Float64Array, spans: readonly Span[], scale = 1): number {
  const powers: number[] = [];
  for (const [from, to] of spans) {
    framePowers(
      Int16Array.from(signal.subarray(from, to), (value) => value * scale),
      powers,
    );
  }
  const level = speechLevel(powers);
  if (level === null) throw new Error("no speech");
  return level.speechDbfs;
}

/** Scales `dry` so its speech level over `spans` is `dbfs`, in int16 units. */
function scaledTo(dry: Float32Array, spans: readonly Span[], dbfs: number): Float64Array {
  const unit = Float64Array.from(dry, (value) => value * 32_767);
  const now = levelOf(unit, spans);
  const gain = amplitude(dbfs - now);
  return unit.map((value) => value * gain);
}

function union(a: readonly Span[], b: readonly Span[]): Span[] {
  const merged: [number, number][] = [];
  for (const [from, to] of [...a, ...b].toSorted((x, y) => x[0] - y[0])) {
    const last = merged.at(-1);
    if (last !== undefined && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}

/** `a` with every stretch of `b` cut out. */
export function minus(a: readonly Span[], b: readonly Span[]): Span[] {
  return a.flatMap(([from, to]) => {
    const left: [number, number][] = [[from, to]];
    for (const [cutFrom, cutTo] of b) {
      const last = left.pop();
      if (last === undefined) break;
      if (cutTo <= last[0] || cutFrom >= last[1]) {
        left.push(last);
        continue;
      }
      if (cutFrom > last[0]) left.push([last[0], cutFrom]);
      if (cutTo < last[1]) left.push([cutTo, last[1]]);
    }
    return left;
  });
}

function toExtents(run: number, spans: readonly Span[]) {
  return spans.map(([from, to]) => ({ trackRunId: run, sampleStart: from, sampleEnd: to }));
}

export interface Call {
  readonly timeline: EpisodeTimeline;
  readonly read: ReadTrackAudio;
  readonly reads: TrackAudioRange[];
  readonly near: Float64Array;
  readonly far: Float64Array;
  readonly leak: Float64Array;
  readonly hiss: Float64Array;
  readonly nearSpans: readonly Span[];
  readonly farSpans: readonly Span[];
  /** Where only the far voice speaks: what the microphone holds there is leak and hiss. */
  readonly farOnly: readonly Span[];
}

export interface CallOptions {
  readonly seconds?: number;
  readonly hissDbfs?: number;
  readonly nearDbfs?: number;
  /**
   * Turns of this many seconds, the far voice first, each third change
   * overlapping by 1.5 s (double-talk); by default both voices talk at will.
   */
  readonly turnSeconds?: number;
  /** The leak under the tap, dB; null: headphones, the microphone hears none of it. */
  readonly leakDb?: number | null;
}

/** 1 where the far voice (or, `near`, the user) holds the floor, ramped over 20 ms. */
function turnMask(samples: number, turnSeconds: number, near: boolean): Float32Array {
  const turn = turnSeconds * RATE;
  const overlap = 1.5 * RATE;
  const ramp = 0.02 * RATE;
  const mask = new Float32Array(samples);
  for (let k = 0; k * turn < samples; k++) {
    if ((k % 2 === 1) !== near) continue;
    const from = k * turn - (k % 3 === 0 && k > 0 ? overlap : 0);
    const to = (k + 1) * turn;
    for (let i = Math.max(0, from); i < Math.min(samples, to); i++) {
      mask[i] = Math.min(1, (i - from) / ramp, (to - i) / ramp);
    }
  }
  return mask;
}

export function call(options: CallOptions = {}): Call {
  const seconds = options.seconds ?? 90;
  let farDry = speechLike(11, seconds);
  let nearDry = speechLike(23, seconds);
  if (options.turnSeconds !== undefined) {
    const farMask = turnMask(farDry.length, options.turnSeconds, false);
    const nearMask = turnMask(nearDry.length, options.turnSeconds, true);
    farDry = farDry.map((value, i) => value * (farMask[i] ?? 0));
    nearDry = nearDry.map((value, i) => value * (nearMask[i] ?? 0));
  }
  const farSpans = spansOf(farDry);
  const nearSpans = spansOf(nearDry);
  const far = scaledTo(farDry, farSpans, TAP_DBFS);
  const near = scaledTo(nearDry, nearSpans, options.nearDbfs ?? NEAR_DBFS);
  const lag = Math.round((LEAK_MS * RATE) / 1000);
  const leakGain = options.leakDb === null ? 0 : amplitude(options.leakDb ?? LEAK_DB);
  const leak = far.map((_, i) => (far[i - lag] ?? 0) * leakGain);
  const rand = random(5);
  const hissLevel = amplitude(options.hissDbfs ?? HISS_DBFS) * 32_767 * Math.sqrt(3);
  const hiss = far.map(() => (rand() * 2 - 1) * hissLevel);
  const tracks = new Map<number, Int16Array>([
    [MIC, Int16Array.from(near, (value, i) => value + (leak[i] ?? 0) + (hiss[i] ?? 0))],
    [TAP, Int16Array.from(far)],
  ]);
  const samples = far.length;
  const timeline: EpisodeTimeline = {
    startedAtMs: 0,
    samples,
    extents: [
      { trackRunId: MIC, sampleStart: 0, sampleEnd: samples, offset: 0 },
      { trackRunId: TAP, sampleStart: 0, sampleEnd: samples, offset: 0 },
    ],
    // Where each side's VAD heard speech, by start (the timeline starts at 0 ms).
    speech: [
      ...union(nearSpans, farSpans).map(([from, to]) => ({
        startMs: (from * 1000) / RATE,
        endMs: (to * 1000) / RATE,
        track: "microphone" as const,
      })),
      ...farSpans.map(([from, to]) => ({
        startMs: (from * 1000) / RATE,
        endMs: (to * 1000) / RATE,
        track: "computer" as const,
      })),
    ].toSorted((a, b) => a.startMs - b.startMs || a.endMs - b.endMs),
    tracks: [
      // The microphone's VAD hears the leak too: its speech spans hold both voices.
      {
        trackKey: "input:BuiltInMicrophoneDevice",
        trackRunIds: [MIC],
        speech: toExtents(MIC, union(nearSpans, farSpans)),
        cancelled: false,
      },
      {
        trackKey: "app:com.apple.avconferenced",
        trackRunIds: [TAP],
        speech: toExtents(TAP, farSpans),
        cancelled: false,
      },
    ],
  };
  const reads: TrackAudioRange[] = [];
  const read: ReadTrackAudio = (range) => {
    reads.push(range);
    const track = tracks.get(range.trackRunId) ?? new Int16Array(samples);
    return { samples: track.slice(range.sampleStart, range.sampleEnd), missing: [] };
  };
  const farOnly = minus(farSpans, nearSpans);
  return { timeline, read, reads, near, far, leak, hiss, nearSpans, farSpans, farOnly };
}
