import type { AnalysisInput, AnalysisRegion } from "@sondine/db";
import { random, speechLike } from "@sondine/engines/synthetic";
import { describe, expect, it } from "vitest";
import { planEpisodeTimeline, type EpisodeTimeline } from "./episode-wav";
import {
  framePowers,
  LEVEL_MATCH,
  matchLevels,
  sampleSpeech,
  speechLevel,
  type LevelMatch,
} from "./level-match";
import type { ReadTrackAudio, TrackAudioRange } from "./track-audio";

// A call taken on the Mac, made up here (no recording): the far voice comes
// from the call's tap at the level the call app gives it, the user's voice
// from the built-in microphone, far quieter, with its hiss and the far voice
// leaking back from the speakers. The levels are those measured on a real
// FaceTime call (ADR 054): no audio of it is here.

const RATE = 16_000;
const MIC = 1;
const TAP = 2;
/** The far voice's speech level on the tap. */
const TAP_DBFS = -22;
/** The user's speech level on the built-in microphone. */
const NEAR_DBFS = -49;
/** The far voice leaking into the microphone, under the tap. */
const LEAK_DB = -29;
const LEAK_MS = 15;
const HISS_DBFS = -66;

type Span = readonly [number, number];

const db = (power: number) => 10 * Math.log10(power);
const amplitude = (dbfs: number) => 10 ** (dbfs / 20);

/** Where `dry` speaks: 20 ms frames 40 dB under its loudest, closer than 300 ms merged. */
function spansOf(dry: Float32Array): Span[] {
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
function levelOf(signal: Float64Array, spans: readonly Span[], scale = 1): number {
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
function minus(a: readonly Span[], b: readonly Span[]): Span[] {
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

interface Call {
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

function call(options: { seconds?: number; hissDbfs?: number; nearDbfs?: number } = {}): Call {
  const seconds = options.seconds ?? 90;
  const farDry = speechLike(11, seconds);
  const nearDry = speechLike(23, seconds);
  const farSpans = spansOf(farDry);
  const nearSpans = spansOf(nearDry);
  const far = scaledTo(farDry, farSpans, TAP_DBFS);
  const near = scaledTo(nearDry, nearSpans, options.nearDbfs ?? NEAR_DBFS);
  const lag = Math.round((LEAK_MS * RATE) / 1000);
  const leak = far.map((_, i) => (far[i - lag] ?? 0) * amplitude(LEAK_DB));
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
    speech: [],
    tracks: [
      // The microphone's VAD hears the leak too: its speech spans hold both voices.
      {
        trackKey: "input:BuiltInMicrophoneDevice",
        trackRunIds: [MIC],
        speech: toExtents(MIC, union(nearSpans, farSpans)),
      },
      {
        trackKey: "app:com.apple.avconferenced",
        trackRunIds: [TAP],
        speech: toExtents(TAP, farSpans),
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

const gainDb = (match: LevelMatch, run: number) => 20 * Math.log10(match.gains.get(run) ?? 1);

describe("level matching", () => {
  it("brings the built-in microphone up toward the call's tap, as far as its hiss allows", () => {
    const scene = call();
    const match = matchLevels(scene.timeline, scene.read);
    const [mic, tap] = match.tracks;
    // Measured on speech spans only, the leak inside the microphone's spans included.
    expect(tap?.speechDbfs).toBeCloseTo(TAP_DBFS, 0);
    expect(Math.abs((mic?.speechDbfs ?? 0) - NEAR_DBFS)).toBeLessThan(2);
    expect(Math.abs((mic?.floorDbfs ?? 0) - HISS_DBFS)).toBeLessThan(3);
    expect(gainDb(match, TAP)).toBeCloseTo(LEVEL_MATCH.targetDbfs - TAP_DBFS, 0);
    // The microphone wants about 26 dB; its hiss and the boost cap give it 18.
    expect(mic?.gainDb).toBe(LEVEL_MATCH.maxBoostDb);

    // The two voices as they come out of the mix: 27 dB apart before, under 10 after.
    const near = (gain: number) => levelOf(scene.near, scene.nearSpans, gain);
    const far = (gain: number) => levelOf(scene.far, scene.farSpans, gain);
    const before = near(1) - far(1);
    const after = near(amplitude(gainDb(match, MIC))) - far(amplitude(gainDb(match, TAP)));
    expect(before).toBeLessThan(-26);
    expect(after).toBeGreaterThan(-10);

    // The far voice leaking into the raised microphone, against the tap's own:
    // from 29 dB under to about 10 dB under, at 15 ms (a comb filter, no echo).
    const powerOf = (signal: Float64Array, gain: number) => {
      let energy = 0;
      let count = 0;
      for (const [from, to] of scene.farOnly) {
        for (let i = from; i < to; i++) energy += ((signal[i] ?? 0) * gain) ** 2;
        count += to - from;
      }
      return energy / count;
    };
    const leakBefore = db(powerOf(scene.leak, 1) / powerOf(scene.far, 1));
    const leakAfter = db(
      powerOf(scene.leak, amplitude(gainDb(match, MIC))) /
        powerOf(scene.far, amplitude(gainDb(match, TAP))),
    );
    expect(leakBefore).toBeCloseTo(LEAK_DB, 0);
    expect(leakAfter).toBeLessThan(-9);
    expect(leakAfter).toBeGreaterThan(-12);
    // The hiss stays under the floor ceiling.
    expect(db(powerOf(scene.hiss, amplitude(gainDb(match, MIC))) / 32_768 ** 2)).toBeLessThan(
      LEVEL_MATCH.floorCeilingDbfs + 1,
    );
  });

  it("raises a noisy microphone only as far as its floor allows", () => {
    const scene = call({ hissDbfs: -52 });
    const match = matchLevels(scene.timeline, scene.read);
    expect(match.tracks[0]?.gainDb).toBeLessThanOrEqual(LEVEL_MATCH.floorCeilingDbfs + 52 + 1);
    expect(match.tracks[0]?.gainDb).toBeGreaterThanOrEqual(0);
  });

  it("lowers a track louder than the target, by at most the cut cap", () => {
    const scene = call({ nearDbfs: -6, hissDbfs: -80 });
    const match = matchLevels(scene.timeline, scene.read);
    expect(match.tracks[0]?.gainDb).toBeLessThan(-10);
    expect(match.tracks[0]?.gainDb).toBeGreaterThanOrEqual(-LEVEL_MATCH.maxCutDb);
  });

  it("leaves a track with too little speech, or silent audio, as recorded", () => {
    const scene = call({ seconds: 20 });
    const short: EpisodeTimeline = {
      ...scene.timeline,
      tracks: [
        {
          trackKey: "input:mic",
          trackRunIds: [MIC],
          speech: [{ trackRunId: MIC, sampleStart: 0, sampleEnd: RATE }],
        },
        {
          trackKey: "app:silent",
          trackRunIds: [3],
          speech: [{ trackRunId: 3, sampleStart: 0, sampleEnd: 10 * RATE }],
        },
      ],
    };
    const match = matchLevels(short, scene.read);
    expect(match.tracks.map((track) => [track.speechDbfs, track.gainDb])).toEqual([
      [null, 0],
      [null, 0],
    ]);
    expect(match.gains.size).toBe(0);
  });

  it("reads only speech spans, so never a deleted sample nor the noise around speech", () => {
    const region = (start: number, end: number): AnalysisRegion => ({
      regionId: start,
      trackRunId: MIC,
      trackKey: "input:mic",
      sourceKind: "input",
      sampleRate: RATE,
      sampleStart: start * RATE,
      sampleEnd: end * RATE,
      sliceStart: start * RATE,
      sliceEnd: null,
      wallStartMs: start * 1000,
      runStartedWallMs: 0,
      runState: "closed",
      runSampleEnd: null,
    });
    const deleted: [number, number] = [14 * RATE, 16 * RATE];
    const input: AnalysisInput = {
      episodeId: 1,
      state: "closed",
      context: "call",
      inputGeneration: 1,
      regions: [region(10, 20), region(30, 40)],
      deleted: new Map([[MIC, [deleted]]]),
    };
    const timeline = planEpisodeTimeline(input, (_run, sample) => (sample * 1000) / RATE);
    const reads: TrackAudioRange[] = [];
    matchLevels(timeline, (range) => {
      reads.push(range);
      return { samples: new Int16Array(range.sampleEnd - range.sampleStart), missing: [] };
    });
    expect(reads.length).toBeGreaterThan(0);
    const speech = [
      [10 * RATE, 14 * RATE],
      [16 * RATE, 20 * RATE],
      [30 * RATE, 40 * RATE],
    ];
    for (const range of reads) {
      expect(range.sampleEnd <= deleted[0] || range.sampleStart >= deleted[1]).toBe(true);
      expect(
        speech.some(([from = 0, to = 0]) => range.sampleStart >= from && range.sampleEnd <= to),
      ).toBe(true);
    }
  });

  it("reads a bounded share of a 3 h call, spread over all of it, whatever its length", () => {
    // 3 h of speech in 20 s spans on two tracks: 2 × 10 800 s, of which 2 × 60 s are read.
    const hours = 3 * 3600 * RATE;
    const spans = (run: number) =>
      Array.from({ length: hours / (20 * RATE) }, (_, k) => ({
        trackRunId: run,
        sampleStart: k * 20 * RATE,
        sampleEnd: (k + 1) * 20 * RATE - RATE,
      }));
    const timeline: EpisodeTimeline = {
      startedAtMs: 0,
      samples: hours,
      extents: [],
      speech: [],
      tracks: [
        { trackKey: "input:mic", trackRunIds: [MIC], speech: spans(MIC) },
        { trackKey: "app:call", trackRunIds: [TAP], speech: spans(TAP) },
      ],
    };
    const rand = random(9);
    const reads: TrackAudioRange[] = [];
    const match = matchLevels(timeline, (range) => {
      reads.push(range);
      const quiet = range.trackRunId === MIC ? 0.004 : 0.08;
      const samples = Int16Array.from(
        { length: range.sampleEnd - range.sampleStart },
        () => (rand() * 2 - 1) * 32_767 * quiet,
      );
      return { samples, missing: [] };
    });
    for (const run of [MIC, TAP]) {
      const own = reads.filter((range) => range.trackRunId === run);
      const read = own.reduce((sum, range) => sum + range.sampleEnd - range.sampleStart, 0);
      expect(read).toBeLessThanOrEqual(LEVEL_MATCH.budgetSamples);
      expect(own.length).toBe(LEVEL_MATCH.budgetSamples / LEVEL_MATCH.windowSamples);
      expect(own[0]?.sampleStart).toBe(0);
      expect(own.at(-1)?.sampleStart).toBeGreaterThan(hours - 5 * 60 * RATE);
    }
    expect(match.tracks.map((track) => track.measuredSamples)).toEqual([
      LEVEL_MATCH.budgetSamples,
      LEVEL_MATCH.budgetSamples,
    ]);
  });
});

const span = (from: number, to: number) => ({ trackRunId: 1, sampleStart: from, sampleEnd: to });

describe("sampling speech", () => {
  it("reads every span within the budget", () => {
    const speech = [span(0, 100), span(200, 250)];
    expect(sampleSpeech(speech, 1_000, 10)).toEqual(speech);
  });

  it("takes evenly spaced windows over the speech beyond it, never across a span's end", () => {
    const speech = [span(0, 100), span(1_000, 1_100), span(5_000, 5_100)];
    const windows = sampleSpeech(speech, 60, 10);
    expect(windows.map((window) => [window.sampleStart, window.sampleEnd])).toEqual([
      [0, 10],
      [50, 60],
      [1_000, 1_010],
      [1_050, 1_060],
      [5_000, 5_010],
      [5_050, 5_060],
    ]);
  });
});
