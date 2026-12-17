import type { AnalysisInput, AnalysisRegion } from "@sondine/db";
import { random } from "@sondine/engines/synthetic";
import { describe, expect, it } from "vitest";
import {
  amplitude,
  call,
  db,
  HISS_DBFS,
  LEAK_DB,
  levelOf,
  MIC,
  NEAR_DBFS,
  RATE,
  TAP,
  TAP_DBFS,
} from "../../../test/synthetic-call";
import { planEpisodeTimeline, type EpisodeTimeline } from "./episode-wav";
import { LEVEL_MATCH, matchLevels, sampleSpeech, type LevelMatch } from "./level-match";
import type { TrackAudioRange } from "./track-audio";

// Level matching on a made-up call (`test/synthetic-call.ts`): synthetic
// voices at the levels measured on a real FaceTime call, no recording.

const gainDb = (match: LevelMatch, run: number) => 20 * Math.log10(match.gains.get(run) ?? 1);

/** A closed microphone region over `[start, end)` seconds. */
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

// The canceller took the leak out (ADR 055): its track is read from the derived run.
const cancelledMic = (scene: ReturnType<typeof call>): EpisodeTimeline => ({
  ...scene.timeline,
  tracks: scene.timeline.tracks.map((track) =>
    track.trackKey.startsWith("input:") ? { ...track, cancelled: true } : track,
  ),
});

// Minutes of synthetic audio per case: about 1 s on a quiet Mac, 2 s on CI,
// more than 15 s on a Mac under heavy load.
describe("level matching", { timeout: 60_000 }, () => {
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

  it("raises a call's microphone without the far voice all the way, within its own caps", () => {
    const scene = call();
    const match = matchLevels(cancelledMic(scene), scene.read);
    const [mic, tap] = match.tracks;
    // About 26 dB wanted, under the 30 dB cap and the floor's room (-66 + 26 < -40).
    // The whole gap, but for what its hiss leaves: -66 dBFS may rise to -40.
    const wanted = LEVEL_MATCH.targetDbfs - (mic?.speechDbfs ?? 0);
    const room = LEVEL_MATCH.cancelledFloorCeilingDbfs - (mic?.floorDbfs ?? 0);
    expect(mic?.gainDb).toBeCloseTo(Math.round(Math.min(wanted, room) * 10) / 10, 5);
    expect(mic?.gainDb).toBeGreaterThan(26);
    expect(tap?.gainDb).toBeCloseTo(LEVEL_MATCH.targetDbfs - TAP_DBFS, 0);
    // A noisy one still stops where its floor would pass the ceiling.
    const noisy = call({ hissDbfs: -52 });
    const capped = matchLevels(cancelledMic(noisy), noisy.read);
    expect(capped.tracks[0]?.gainDb).toBeLessThanOrEqual(
      LEVEL_MATCH.cancelledFloorCeilingDbfs + 52 + 1,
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
          cancelled: false,
        },
        {
          trackKey: "app:silent",
          trackRunIds: [3],
          speech: [{ trackRunId: 3, sampleStart: 0, sampleEnd: 10 * RATE }],
          cancelled: false,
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
        { trackKey: "input:mic", trackRunIds: [MIC], speech: spans(MIC), cancelled: false },
        { trackKey: "app:call", trackRunIds: [TAP], speech: spans(TAP), cancelled: false },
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
