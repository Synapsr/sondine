import { EngineError } from "@sondine/engines";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  fakeDiarizer,
  talkReader,
  type FakeDiarizer,
  type Talk,
} from "../../../test/fake-diarizer";
import {
  LiveVoices,
  matchVoices,
  roomQuiet,
  type VoicedExtent,
  type VoicedTurn,
} from "./live-voices";

const RATE = 16_000;
const START = Date.UTC(2027, 0, 1, 10);
const RUN = 1;

let diarizer: FakeDiarizer;
let available: boolean;
let busy: boolean;
let clock: number;
let heard: number;
let talk: Talk;
let published: VoicedTurn[];
let voices: LiveVoices;

beforeEach(() => {
  diarizer = fakeDiarizer();
  available = true;
  busy = false;
  clock = START;
  heard = 0;
  talk = [];
  published = [];
  voices = new LiveVoices({
    diarizer: () => (available ? diarizer : null),
    readAudio: () => talkReader(new Map([[RUN, talk]])),
    busy: () => busy,
    onHeard: () => void (heard += 1),
    published: () => published,
    log: { info: () => undefined, warn: () => undefined },
    now: () => clock,
  });
});

afterEach(() => voices.stop());

const extent = (from: number, to: number, done = true): VoicedExtent => ({
  trackRunId: RUN,
  from: from * RATE,
  to: to * RATE,
  done,
  startMs: START + from * 1000,
});

/** Everything there is to hear of these stretches, heard. */
async function hear(...extents: VoicedExtent[]): Promise<void> {
  const target = { episodeId: 1, extents };
  voices.know(target);
  voices.follow([target]);
  clock = Math.max(clock, ...extents.map(({ startMs, from, to }) => startMs + (to - from) / 16));
  while (await voices.stepOnce()) /* until nothing is left */ ;
}

const said = () =>
  voices
    .turns(1)
    .map(({ from, to, voice }) => [
      Number((from / RATE).toFixed(2)),
      Number((to / RATE).toFixed(2)),
      voice,
    ]);
const stateOf = (from: number, to: number) =>
  voices.stateOf(
    1,
    `${from}:${to}`,
    { trackRunId: RUN, from: from * RATE, to: to * RATE },
    START + from * 1000,
  );

describe("live voices", () => {
  it("numbers the voices of a conversation in the order they are told apart", async () => {
    talk = [
      [10, 13, 4],
      [14, 17, 2],
      [30, 33, 4],
    ];
    await hear(extent(9.5, 18));
    expect(said()).toEqual([
      [9.85, 13.15, 1],
      [13.85, 17.15, 2],
    ]);
    expect(stateOf(9.5, 18)).toBe("heard");
    await hear(extent(9.5, 18), extent(29.5, 33.5));
    expect(said().at(-1)).toEqual([29.85, 33.15, 1]);
    // One stream, and nothing given twice: 12.5 s of speech and 2 s of silence after each.
    expect([...diarizer.fed]).toEqual([["s1", 16.5]]);
    expect(heard).toBeGreaterThan(0);
  });

  it("gives the turns of a sentence still being said, and waits for its end to settle it", async () => {
    talk = [
      [0, 4, 0],
      [5, 20, 1],
    ];
    await hear(extent(0, 8, false));
    expect(said()).toEqual([[0, 4.15, 1]]);
    expect(voices.speaking(1, RUN)).toBeNull();
    expect(diarizer.fed.get("s1")).toBe(8);
    expect(stateOf(0, 8)).toBe("pending");
    await hear(extent(0, 22));
    expect(said()).toHaveLength(2);
    expect(stateOf(0, 22)).toBe("heard");
  });

  it("says who is speaking once the voice has a number", async () => {
    talk = [
      [0, 4, 0],
      [5, 8, 1],
      [9, 20, 0],
    ];
    await hear(extent(0, 12, false));
    expect(voices.speaking(1, RUN)).toBe(1);
    expect(voices.speaking(1, 2)).toBeNull();
  });

  it("keeps each number after a pause, by hearing the last minutes again", async () => {
    talk = [
      [0, 20, 3],
      [21, 40, 1],
      [60, 70, 1],
      [71, 80, 3],
      [81, 90, 2],
    ];
    await hear(extent(0, 41));
    voices.rest();
    expect(diarizer.stops).toBe(1);
    await hear(extent(0, 41), extent(60, 91));
    expect([...new Set(said().map(([, , voice]) => voice))]).toEqual([1, 2, 3]);
    expect(said().filter(([from]) => (from ?? 0) >= 59)).toEqual([
      [60, 70.15, 2],
      [70.85, 80.15, 1],
      [80.85, 90.15, 3],
    ]);
  });

  it("gives a new number to a voice it cannot be sure of", async () => {
    talk = [
      [0, 2, 0],
      [3, 30, 1],
      [60, 70, 0],
    ];
    await hear(extent(0, 31));
    voices.rest();
    // Two seconds of a voice do not say who it is.
    await hear(extent(0, 31), extent(60, 71));
    expect(said().at(-1)).toEqual([60, 70.15, 3]);
  });

  it("starts from the published turns when core restarted", async () => {
    published = [
      { trackRunId: RUN, from: 0, to: 20 * RATE, voice: 1 },
      { trackRunId: RUN, from: 21 * RATE, to: 40 * RATE, voice: 2 },
    ];
    talk = [
      [0, 20, 3],
      [21, 40, 1],
      [60, 70, 1],
    ];
    const target = { episodeId: 1, extents: [extent(0, 40.5)] };
    voices.know(target);
    expect(stateOf(0, 40.5)).toBe("heard");
    await hear(extent(0, 40.5), extent(60, 71));
    expect(said().at(-1)).toEqual([60, 70.15, 2]);
  });

  it("keeps nothing of what was deleted, and never hears it again", async () => {
    talk = [
      [0, 20, 0],
      [21, 40, 1],
    ];
    await hear(extent(0, 41));
    voices.deleted();
    expect(voices.turns(1)).toEqual([]);
    expect(diarizer.stops).toBe(1);
    published = [{ trackRunId: RUN, from: 0, to: 20 * RATE, voice: 1 }];
    await hear(extent(0, 20), extent(50, 52));
    expect(said()).toEqual([[0, 20, 1]]);
    // Heard again: the first 20 s, the new 2, and their silence; not what went.
    expect(diarizer.fed.get("s2")).toBe(26);
  });

  it("drops a conversation with its voices, even while it is being heard", async () => {
    talk = [[0, 20, 0]];
    diarizer.hang = true;
    voices.follow([{ episodeId: 1, extents: [extent(0, 21)] }]);
    clock += 21_000;
    const step = voices.stepOnce();
    voices.drop(1);
    diarizer.release();
    await step;
    expect(diarizer.forgotten).toEqual(["s1"]);
    expect(voices.turns(1)).toEqual([]);
  });

  it("waits a few seconds for a sentence's voices, then lets it be read", () => {
    clock = START + 10_000;
    expect(stateOf(0, 8)).toBe("pending");
    clock += 3_900;
    expect(stateOf(0, 8)).toBe("pending");
    clock += 200;
    expect(stateOf(0, 8)).toBe("none");
    // Too old to be caught up, or nothing to hear it with: at once.
    clock = START + 31 * 60_000;
    expect(stateOf(20, 30)).toBe("none");
    available = false;
    expect(stateOf(31 * 60 - 10, 31 * 60)).toBe("none");
  });

  it("goes on without voices when the worker fails, and tries again after longer pauses", async () => {
    talk = [[0, 20, 0]];
    const pauses = [5_000, 30_000, 120_000];
    for (const pause of pauses) {
      diarizer.fail = new EngineError("crashed", "gone");
      await hear(extent(0, 21));
      expect(stateOf(0, 21)).toBe("none");
      expect(said()).toEqual([]);
      clock += pause - 1;
      expect(await voices.stepOnce()).toBe(false);
      clock += 1;
    }
    await hear(extent(0, 21));
    expect(said().length).toBeGreaterThan(0);
  });

  it("gives nothing while a dictation goes on, and ends the worker once nothing is open", async () => {
    voices = new LiveVoices({
      diarizer: () => diarizer,
      readAudio: () => talkReader(new Map([[RUN, [[0, 20, 0]]]])),
      busy: () => busy,
      onHeard: () => void (heard += 1),
      published: () => [],
      log: { info: () => undefined, warn: () => undefined },
      now: () => clock,
      timing: { idleMs: 0 },
    });
    busy = true;
    voices.start();
    clock += 21_000;
    voices.follow([{ episodeId: 1, extents: [extent(0, 21)] }]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(diarizer.fed.size).toBe(0);
    busy = false;
    await waitFor(() => heard > 0);
    voices.follow([]);
    await waitFor(() => diarizer.stops > 0);
  });
});

describe("matching voices", () => {
  const turn = (from: number, to: number, voice: number): VoicedTurn => ({
    trackRunId: RUN,
    from: from * RATE,
    to: to * RATE,
    voice,
  });
  const all = [{ trackRunId: RUN, from: 0, to: 100 * RATE }];

  it("refuses a voice that holds two numbers' speech, or half of one's", () => {
    // One voice now where there were two.
    expect(matchVoices([turn(0, 20, 0)], [turn(0, 10, 1), turn(10, 20, 2)], all)).toEqual(
      new Map(),
    );
    // A third of what the number said.
    expect(matchVoices([turn(0, 10, 0)], [turn(0, 30, 1)], all)).toEqual(new Map());
    expect(matchVoices([turn(0, 28, 0)], [turn(0, 30, 1)], all)).toEqual(new Map([[0, 1]]));
  });
});

describe("the quiet between two sentences", () => {
  const loudest = (samples: Int16Array) =>
    samples.reduce((max, v) => Math.max(max, Math.abs(v)), 0);

  it("is as faint as the quietest moment just heard", () => {
    const recent = new Int16Array(2 * RATE).fill(8_000);
    recent.fill(20, RATE, RATE + RATE / 10);
    const quiet = loudest(roomQuiet(recent));
    expect(quiet).toBeGreaterThan(20);
    expect(quiet).toBeLessThan(40);
  });

  it("is silence after silence, and never loud", () => {
    expect(loudest(roomQuiet(new Int16Array(RATE)))).toBe(0);
    expect(loudest(roomQuiet(new Int16Array(RATE).fill(8_000)))).toBeLessThanOrEqual(400);
  });
});

async function waitFor(done: () => boolean): Promise<void> {
  const until = Date.now() + 3_000;
  while (!done()) {
    if (Date.now() > until) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
