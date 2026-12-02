import type { AnalysisInput, AnalysisRegion } from "@sondine/db";
import { describe, expect, it } from "vitest";
import { MEDIA_SLICE_BYTES } from "../../shared/byte-range";
import { planRequests } from "../analysis/requests";
import {
  mixTimeline,
  planEpisodeTimeline,
  LIMITER_KNEE,
  readTimelineBytes,
  softLimit,
  withDerivedRuns,
  WAV_HEADER_BYTES,
  wavByteLength,
  type EpisodeTimeline,
  type WallMsAt,
} from "./episode-wav";
import type { MissingSpan, ReadTrackAudio, TrackAudioRange } from "./track-audio";

// Samples are generated here; no audio file is read or written.

const RATE = 16_000;
const s = (sec: number) => Math.round(sec * RATE);
const T0 = 1_793_610_000_000;

const trackKeys: Record<number, string> = { 1: "input:mic", 2: "system:other", 3: "app:com.zoom" };

function region(
  trackRunId: number,
  startSec: number,
  endSec: number,
  options: Partial<AnalysisRegion> = {},
): AnalysisRegion {
  return {
    regionId: trackRunId * 100_000 + startSec,
    trackRunId,
    trackKey: trackKeys[trackRunId] ?? `app:${trackRunId}`,
    sourceKind: trackRunId === 1 ? "input" : "system",
    sampleRate: RATE,
    sampleStart: s(startSec),
    sampleEnd: s(endSec),
    sliceStart: s(startSec),
    sliceEnd: null,
    wallStartMs: T0 + startSec * 1000,
    runStartedWallMs: T0,
    runState: "closed",
    runSampleEnd: null,
    ...options,
  };
}

function input(
  regions: readonly AnalysisRegion[],
  deleted: Record<number, [number, number][]> = {},
): AnalysisInput {
  return {
    episodeId: 1,
    state: "closed",
    context: "in_person",
    inputGeneration: 1,
    regions,
    deleted: new Map(Object.entries(deleted).map(([run, ranges]) => [Number(run), ranges])),
  };
}

/** Every run starts at T0 on the wall clock (plus `startsAtSec` for some runs). */
const wallMsAt =
  (startsAtSec: Record<number, number> = {}): WallMsAt =>
  (trackRunId, sample) =>
    T0 + (startsAtSec[trackRunId] ?? 0) * 1000 + (sample * 1000) / RATE;

/**
 * A reader where `fill` gives each sample's value and `missing` the spans it
 * zero-fills. Records every read.
 */
function source(
  fill: (trackRunId: number, sample: number) => number,
  missing: (range: TrackAudioRange) => MissingSpan[] = () => [],
) {
  const reads: TrackAudioRange[] = [];
  const read: ReadTrackAudio = (range) => {
    reads.push(range);
    const samples = new Int16Array(range.sampleEnd - range.sampleStart);
    const gaps = missing(range);
    for (let i = 0; i < samples.length; i++) {
      const sample = range.sampleStart + i;
      const hole = gaps.some((gap) => gap.sampleStart <= sample && sample < gap.sampleEnd);
      samples[i] = hole ? 0 : fill(range.trackRunId, sample);
    }
    return { samples, missing: gaps };
  };
  return { read, reads };
}

/** Sample values that tell runs and positions apart. */
const stepFill = (run: number, sample: number) => run * 1_000 + (sample % 7);
const rampFill = (run: number, sample: number) => ((sample * (run + 3)) % 60_001) - 30_000;
/** Loud enough that three tracks clip where they overlap. */
const loudFill = (run: number, sample: number) => ((sample * (run * 7 + 1)) % 50_001) - 25_000;

const wav = (timeline: EpisodeTimeline, read: ReadTrackAudio) =>
  readTimelineBytes(timeline, read, 0, wavByteLength(timeline));

const pcm = (bytes: Uint8Array) =>
  new Int16Array(bytes.buffer, bytes.byteOffset + WAV_HEADER_BYTES, bytes.length / 2 - 22);

/**
 * What the timeline must hold, computed without the timeline: each run's
 * audible samples (what transcription reads, deleted ranges cut out) placed
 * by the run's wall clock from the earliest extent before deletion, summed
 * and put through the soft limiter.
 */
function oracle(
  episode: AnalysisInput,
  fill: (trackRunId: number, sample: number) => number,
  startsAtSec: Record<number, number> = {},
  /** Only positions in [from, to) are asked: the extents elsewhere are skipped. */
  window?: readonly [number, number],
) {
  const planned = planRequests(episode).flatMap((plan) => plan.extents);
  const all = planRequests({ ...episode, deleted: new Map() }).flatMap((plan) => plan.extents);
  const runStart = (run: number) => T0 + (startsAtSec[run] ?? 0) * 1000;
  const originMs = Math.min(
    ...all.map((e) => runStart(e.trackRunId) + (e.sampleStart * 1000) / RATE),
  );
  const shift = (run: number) => Math.round(((runStart(run) - originMs) * RATE) / 1000);
  const audible =
    window === undefined
      ? planned
      : planned.filter((extent) => {
          const at = shift(extent.trackRunId);
          return extent.sampleStart + at < window[1] && extent.sampleEnd + at > window[0];
        });
  return (position: number) => {
    let sum = 0;
    for (const extent of audible) {
      const sample = position - shift(extent.trackRunId);
      if (sample >= extent.sampleStart && sample < extent.sampleEnd) {
        sum += fill(extent.trackRunId, sample);
      }
    }
    return softLimit(sum);
  };
}

describe("episode timeline", () => {
  it("writes a mono 16 kHz PCM16 WAV of the extents", () => {
    // One 70 s region: extent [8.5 s, 80.8 s) with roll.
    const { read } = source((_run, sample) => sample % 1000);
    const timeline = planEpisodeTimeline(input([region(1, 10, 80)]), wallMsAt());
    const total = s(80.8) - s(8.5);
    expect(timeline).toMatchObject({ startedAtMs: T0 + 8_500, samples: total });
    const bytes = wav(timeline, read);

    const view = new DataView(bytes.buffer);
    const text = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
    expect(bytes.byteLength).toBe(WAV_HEADER_BYTES + total * 2);
    expect(text(0)).toBe("RIFF");
    expect(view.getUint32(4, true)).toBe(36 + total * 2);
    expect(text(8)).toBe("WAVE");
    expect(text(12)).toBe("fmt ");
    expect(view.getUint32(16, true)).toBe(16);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint32(28, true)).toBe(32_000);
    expect(view.getUint16(32, true)).toBe(2);
    expect(view.getUint16(34, true)).toBe(16);
    expect(text(36)).toBe("data");
    expect(view.getUint32(40, true)).toBe(total * 2);
    const samples = pcm(bytes);
    for (const at of [0, s(30), total - 1]) {
      expect(samples[at], `sample ${at}`).toBe((s(8.5) + at) % 1000);
    }
  });

  it("places tracks on one wall-clock timeline and mixes them without overflow", () => {
    // Mic speech 2-4 s (extent 0.5-4.8 s), system speech 3-5 s (extent 1.5-5.8 s).
    const episode = input([region(1, 2, 4), region(2, 3, 5)]);
    const timeline = planEpisodeTimeline(episode, wallMsAt());
    expect(timeline).toMatchObject({ startedAtMs: T0 + 500, samples: s(5.3) });
    const mixed = pcm(wav(timeline, source((run) => (run === 1 ? 20_000 : 20_000)).read));
    expect(mixed[0]).toBe(20_000);
    expect(mixed[s(1) - 1]).toBe(20_000);
    // Both tracks: 40,000 bends under full scale instead of wrapping or clipping flat.
    expect(mixed[s(1)]).toBe(softLimit(40_000));
    expect(mixed[s(1)]).toBeGreaterThan(30_000);
    expect(mixed[s(1)]).toBeLessThan(32_767);
    expect(mixed[s(4.3) - 1]).toBe(softLimit(40_000));
    expect(mixed[s(4.3)]).toBe(20_000);
    expect(mixed[s(5.3) - 1]).toBe(20_000);

    const negative = pcm(wav(timeline, source(() => -20_000).read));
    expect(negative[s(2)]).toBe(-softLimit(40_000));
    const quiet = pcm(wav(timeline, source((run) => (run === 1 ? 1_200 : -200)).read));
    expect(quiet[s(2)]).toBe(1_000);
  });

  it("sums every track before limiting, so the order of the tracks never matters", () => {
    // 20 000 + 20 000 - 20 000 is 20 000, not a limited 40 000 minus 20 000.
    const episode = input([region(1, 2, 4), region(2, 2, 4), region(3, 2, 4)]);
    const timeline = planEpisodeTimeline(episode, wallMsAt());
    const { read } = source((run) => (run === 3 ? -20_000 : 20_000));
    expect(mixTimeline(timeline, read, s(1), s(1) + 1)[0]).toBe(20_000);
  });

  it("scales each run by its gain before the sum", () => {
    const episode = input([region(1, 2, 4), region(2, 2, 4)]);
    const timeline = planEpisodeTimeline(episode, wallMsAt());
    const { read } = source((run) => (run === 1 ? 1_000 : 4_000));
    const gains = new Map([[1, 4]]);
    // Run 1 raised four times, run 2 (no gain) as recorded.
    expect(mixTimeline(timeline, read, s(1), s(1) + 1, gains)[0]).toBe(8_000);
    expect(mixTimeline(timeline, read, s(1), s(1) + 1)[0]).toBe(5_000);
  });

  it("reads a microphone run from its copy as a track of its own, its other runs as they were", () => {
    // The microphone restarted during the call: runs 1 and 4, only run 1 has a copy (run 9).
    const episode = input([
      region(1, 10, 20),
      region(4, 30, 40, { trackKey: "input:mic", sourceKind: "input" }),
      region(2, 12, 14),
    ]);
    const timeline = withDerivedRuns(planEpisodeTimeline(episode, wallMsAt()), new Map([[1, 9]]));
    expect(
      timeline.tracks.map((track) => [track.trackKey, track.trackRunIds, track.cancelled]),
    ).toEqual([
      ["input:mic", [4], false],
      ["input:mic#aec", [9], true],
      ["system:other", [2], false],
    ]);
    expect(timeline.extents.map((extent) => extent.trackRunId).toSorted()).toEqual([2, 4, 9]);
    expect(timeline.tracks[1]?.speech).toEqual([
      { trackRunId: 9, sampleStart: s(10), sampleEnd: s(20) },
    ]);
  });

  it("knows each track's runs and speech, to measure its level", () => {
    const episode = input([region(1, 10, 20), region(2, 12, 14), region(1, 30, 31)], {
      1: [[s(14), s(16)]],
    });
    expect(planEpisodeTimeline(episode, wallMsAt()).tracks).toEqual([
      {
        trackKey: "input:mic",
        trackRunIds: [1],
        speech: [
          { trackRunId: 1, sampleStart: s(10), sampleEnd: s(14) },
          { trackRunId: 1, sampleStart: s(16), sampleEnd: s(20) },
          { trackRunId: 1, sampleStart: s(30), sampleEnd: s(31) },
        ],
        cancelled: false,
      },
      {
        trackKey: "system:other",
        trackRunIds: [2],
        speech: [{ trackRunId: 2, sampleStart: s(12), sampleEnd: s(14) }],
        cancelled: false,
      },
    ]);
  });

  it("places runs that started at different wall times", () => {
    // The system run started 2 s after the mic run: its sample 0 is at T0 + 2 s.
    const episode = input([region(1, 2, 4), region(2, 1, 3, { runStartedWallMs: T0 + 2_000 })]);
    const starts = { 2: 2 };
    const timeline = planEpisodeTimeline(episode, wallMsAt(starts));
    const expected = oracle(episode, stepFill, starts);
    const samples = pcm(wav(timeline, source(stepFill).read));
    for (let at = 0; at < samples.length; at += 97)
      expect(samples[at], `sample ${at}`).toBe(expected(at));
  });

  it("never reads a deleted range, plays it silent, and keeps every other offset", () => {
    // Speech 10-20 s with 14-16 s deleted: extents 8.5-14 s and 16-20.8 s.
    const deleted: [number, number] = [s(14), s(16)];
    const { read, reads } = source(() => 5_000);
    const timeline = planEpisodeTimeline(input([region(1, 10, 20)], { 1: [deleted] }), wallMsAt());
    const samples = pcm(wav(timeline, read));
    expect(reads.length).toBeGreaterThan(0);
    for (const range of reads) {
      expect(range.sampleEnd <= deleted[0] || range.sampleStart >= deleted[1]).toBe(true);
    }
    const at = (sec: number) => s(sec - 8.5);
    expect(samples.length).toBe(at(20.8));
    expect(samples[at(14) - 1]).toBe(5_000);
    expect(samples.subarray(at(14), at(16)).every((sample) => sample === 0)).toBe(true);
    expect(samples[at(16)]).toBe(5_000);
  });

  it("says where speech is, on which side, without roll or deleted ranges", () => {
    const episode = input([region(1, 10, 20), region(2, 12, 14), region(3, 30, 31)], {
      1: [[s(14), s(16)]],
    });
    expect(planEpisodeTimeline(episode, wallMsAt()).speech).toEqual([
      { startMs: T0 + 10_000, endMs: T0 + 14_000, track: "microphone" },
      { startMs: T0 + 12_000, endMs: T0 + 14_000, track: "computer" },
      { startMs: T0 + 16_000, endMs: T0 + 20_000, track: "microphone" },
      { startMs: T0 + 30_000, endMs: T0 + 31_000, track: "computer" },
    ]);
  });

  it("keeps the frame when a deletion cuts the timeline's head or tail", () => {
    // Mic 10-20 s, system 30-40 s; the mic's first 3 s and the system's last 2 s deleted.
    const regions = [region(1, 10, 20), region(2, 30, 40)];
    const before = planEpisodeTimeline(input(regions), wallMsAt());
    const deleted = {
      1: [[s(8), s(11.5)]] as [number, number][],
      2: [[s(39), s(41)]] as [number, number][],
    };
    const { read, reads } = source(() => 5_000);
    const after = planEpisodeTimeline(input(regions, deleted), wallMsAt());
    expect(after.startedAtMs).toBe(before.startedAtMs);
    expect(after.samples).toBe(before.samples);
    const samples = pcm(wav(after, read));
    const at = (sec: number) => s(sec - 8.5);
    expect(samples.subarray(0, at(11.5)).every((sample) => sample === 0)).toBe(true);
    expect(samples[at(11.5)]).toBe(5_000);
    expect(samples[at(39) - 1]).toBe(5_000);
    expect(samples.subarray(at(39)).every((sample) => sample === 0)).toBe(true);
    for (const range of reads) {
      const cuts = deleted[range.trackRunId as 1 | 2];
      for (const [from, to] of cuts) {
        expect(range.sampleEnd <= from || range.sampleStart >= to).toBe(true);
      }
    }
  });

  it("keeps a given frame and cuts what falls outside it", () => {
    const timeline = planEpisodeTimeline(
      input([region(1, 10, 20), region(2, 30, 40)]),
      wallMsAt(),
      {
        startedAtMs: T0 + 12_000,
        samples: s(20),
      },
    );
    expect(timeline.startedAtMs).toBe(T0 + 12_000);
    expect(timeline.samples).toBe(s(20));
    expect(timeline.extents).toEqual([
      { trackRunId: 1, sampleStart: s(12), sampleEnd: s(20.8), offset: 0 },
      { trackRunId: 2, sampleStart: s(28.5), sampleEnd: s(32), offset: s(16.5) },
    ]);
  });

  it("plays missing or expired audio as silence", () => {
    const expired = { sampleStart: s(12), sampleEnd: s(13), reason: "expired" as const };
    const { read } = source(
      () => 5_000,
      (range) =>
        range.sampleStart < expired.sampleEnd && expired.sampleStart < range.sampleEnd
          ? [expired]
          : [],
    );
    const samples = pcm(wav(planEpisodeTimeline(input([region(1, 10, 20)]), wallMsAt()), read));
    const at = (sec: number) => s(sec - 8.5);
    expect(samples[at(12) - 1]).toBe(5_000);
    expect(samples.subarray(at(12), at(13)).every((sample) => sample === 0)).toBe(true);
    expect(samples[at(13)]).toBe(5_000);
  });

  it("has nothing to hear while no region has ended, and reads nothing", () => {
    const { read, reads } = source(() => 5_000);
    const open = region(1, 10, 20, { sampleEnd: null });
    const timeline = planEpisodeTimeline({ ...input([open]), state: "open" }, wallMsAt());
    expect(timeline).toEqual({
      startedAtMs: null,
      samples: 0,
      extents: [],
      speech: [],
      tracks: [],
    });
    expect(wav(timeline, read).byteLength).toBe(WAV_HEADER_BYTES);
    expect(reads).toEqual([]);
  });
});

describe("the soft limiter", () => {
  it("leaves every sample under the knee as it is", () => {
    const knee = Math.floor(LIMITER_KNEE * 32_768);
    for (const value of [0, 1, -1, 12_345, -20_000, knee, -knee]) {
      expect(softLimit(value)).toBe(value);
    }
  });

  it("bends louder sums smoothly, never past full scale, in order", () => {
    let previous = softLimit(22_000);
    for (let value = 22_001; value <= 200_000; value += 7) {
      const bent = softLimit(value);
      expect(bent).toBeGreaterThanOrEqual(previous);
      expect(bent - previous).toBeLessThanOrEqual(7);
      expect(bent).toBeLessThanOrEqual(32_767);
      expect(softLimit(-value)).toBe(-bent);
      previous = bent;
    }
    // Two full-scale tracks still keep a little room under full scale.
    expect(softLimit(65_534)).toBeLessThan(32_767);
  });
});

describe("byte ranges of the timeline's WAV", () => {
  it("gives exactly the bytes of the whole file at any offset, odd ones included", () => {
    const episode = input([region(1, 2, 9), region(2, 5, 12), region(3, 20, 25)]);
    const timeline = planEpisodeTimeline(episode, wallMsAt());
    const fill = rampFill;
    const whole = wav(timeline, source(fill).read);
    const total = whole.byteLength;
    const expected = oracle(episode, fill);
    const samples = pcm(whole);
    for (let at = 0; at < samples.length; at += 13)
      expect(samples[at], `sample ${at}`).toBe(expected(at));
    for (const [start, end] of [
      [0, 1],
      [0, 44],
      [3, 47],
      [43, 46],
      [44, 45],
      [45, 46],
      [1_001, 70_003],
      [s(7) * 2 + 1, s(7) * 2 + 2],
      [total - 3, total],
      [total, total],
    ] as const) {
      const part = readTimelineBytes(timeline, source(fill).read, start, end);
      expect(part.byteLength).toBe(end - start);
      expect(part.buffer.byteLength, "the slice owns its whole buffer").toBe(end - start);
      expect(
        Buffer.from(part).equals(Buffer.from(whole.subarray(start, end))),
        `${start}-${end}`,
      ).toBe(true);
    }
    expect(() => readTimelineBytes(timeline, source(fill).read, 0, total + 1)).toThrow(RangeError);
    expect(() => readTimelineBytes(timeline, source(fill).read, 10, 9)).toThrow(RangeError);
  });

  it("seeks into a 3 h, three-track episode: the slice's bytes, read from only what it covers", () => {
    // Every 70 s the mic speaks 10 s, the system 25 s later, a call app 50 s
    // later: about 460 extents over 3 h (gaps beyond the 45 s in-person gap).
    const regions: AnalysisRegion[] = [];
    for (let at = 10; at + 60 < 3 * 3600; at += 70) {
      regions.push(
        region(1, at, at + 10),
        region(2, at + 25, at + 33),
        region(3, at + 50, at + 55),
      );
    }
    const deleted = { 2: [[s(5_400 + 25 + 2), s(5_400 + 25 + 4)]] as [number, number][] };
    const episode = input(regions, deleted);
    const fill = loudFill;

    const timeline = planEpisodeTimeline(episode, wallMsAt());
    expect(timeline.samples).toBeGreaterThan(s(3 * 3600 - 80));
    expect(timeline.extents.length).toBeGreaterThan(400);

    // Mid-episode, at an odd byte, a full slice.
    const start = WAV_HEADER_BYTES + 2 * s(5_400) + 1;
    const { read, reads } = source(fill);
    const slice = readTimelineBytes(timeline, read, start, start + MEDIA_SLICE_BYTES);

    const first = (start - WAV_HEADER_BYTES - 1) / 2;
    const count = (slice.length - 1) >> 1;
    // Every sample of the slice against the oracle, which only weighs the few
    // extents under it, and one assertion: the first sample that differs.
    const expected = oracle(episode, fill, {}, [first, first + 1 + count]);
    const view = new DataView(slice.buffer);
    // Byte 0 is the high byte of sample `first`; then whole samples.
    expect(slice[0]).toBe((expected(first) >> 8) & 0xff);
    let differs: { position: number; got: number; want: number } | null = null;
    for (let k = 0; k < count && differs === null; k++) {
      const position = first + 1 + k;
      const got = view.getInt16(1 + 2 * k, true);
      const want = expected(position);
      if (got !== want) differs = { position, got, want };
    }
    expect(differs).toBeNull();
    // Only the samples under the slice were asked for, never the deleted ones:
    // what a seek costs, counted rather than timed on a Mac that may be busy.
    const window = MEDIA_SLICE_BYTES / 2 + 1;
    for (const range of reads) {
      expect(range.sampleEnd - range.sampleStart).toBeLessThanOrEqual(window);
      for (const [from, to] of deleted[range.trackRunId as 2] ?? []) {
        expect(range.sampleEnd <= from || range.sampleStart >= to).toBe(true);
      }
    }
    const asked = reads.reduce((sum, range) => sum + range.sampleEnd - range.sampleStart, 0);
    expect(asked).toBeLessThanOrEqual(3 * window);
  });
});
