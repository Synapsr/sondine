import type { Heard } from "@sondine/engines";
import { describe, expect, it } from "vitest";
import { LiveTurns, quietestMoment } from "./live-turns";

const heard = (
  settled: number,
  segments: readonly [number, number, number][] = [],
  speaking: readonly [number, number][] = [],
): Heard => ({
  settled,
  segments: segments.map(([start, end, voice]) => ({ start, end, voice })),
  speaking: speaking.map(([start, voice]) => ({ start, voice })),
});
const turns = () => new LiveTurns((from) => from + 0.5);

describe("live turns", () => {
  it("joins a voice's segments under two seconds apart when nobody else spoke", () => {
    const live = turns();
    expect(live.hear(heard(2.2, [[0, 2, 0]]))).toEqual([]);
    expect(live.hear(heard(5.6, [[3.8, 5.5, 0]]))).toEqual([]);
    expect(live.open()).toEqual([{ voice: 0, start: 0, end: 5.5 }]);
    expect(live.hear(heard(7.6))).toEqual([{ voice: 0, start: 0, end: 5.5 }]);
    expect(live.open()).toEqual([]);
  });

  it("joins them under half a second only once someone else spoke between", () => {
    const live = turns();
    const done = live.hear(
      heard(20, [
        [0, 2, 0],
        [1.5, 2.6, 1],
        [2.4, 4, 0],
        [4.2, 4.8, 1],
        [5, 7, 0],
      ]),
    );
    expect(done).toEqual([
      { voice: 1, start: 1.5, end: 2.6 },
      { voice: 0, start: 0, end: 4 },
      { voice: 1, start: 4.2, end: 4.8 },
      { voice: 0, start: 5, end: 7 },
    ]);
  });

  it("ends a turn as soon as someone else speaks after it", () => {
    const live = turns();
    expect(live.hear(heard(2.4, [[0, 2, 0]]))).toEqual([]);
    expect(live.hear(heard(3, [], [[2.5, 1]]))).toEqual([{ voice: 0, start: 0, end: 2 }]);
  });

  it("ends every turn where the speech given is over", () => {
    const live = turns();
    live.hear(heard(2, [], [[0, 0]]));
    live.pause(3);
    expect(live.hear(heard(3.2, [[0, 2.5, 0]]))).toEqual([{ voice: 0, start: 0, end: 2.5 }]);
    expect(live.hear(heard(5, [], [[3.5, 0]]))).toEqual([]);
    expect(live.open()).toEqual([{ voice: 0, start: 3.5, end: 5 }]);
  });

  it("keeps two voices apart when they speak at once", () => {
    const live = turns();
    const done = live.hear(
      heard(8, [
        [0, 3, 0],
        [2, 5, 1],
      ]),
    );
    expect(done).toEqual([
      { voice: 0, start: 0, end: 3 },
      { voice: 1, start: 2, end: 5 },
    ]);
  });

  it("starts another turn past fifteen seconds, and drops what is too short to read", () => {
    const live = turns();
    const done = live.hear(
      heard(24, [
        [0, 8, 0],
        [8.2, 12, 0],
        [13, 18, 0],
        [21, 21.1, 1],
      ]),
    );
    expect(done).toEqual([
      { voice: 0, start: 0, end: 12 },
      { voice: 0, start: 13, end: 18 },
    ]);
  });

  it("shows who speaks before the segment ends, and gives it once", () => {
    const live = turns();
    expect(live.hear(heard(3, [], [[1, 2]]))).toEqual([]);
    expect(live.open()).toEqual([{ voice: 2, start: 1, end: 3 }]);
    expect(live.hear(heard(7, [[1, 5, 2]]))).toEqual([{ voice: 2, start: 1, end: 5 }]);
  });

  it("cuts a voice that never pauses, and loses none of it", () => {
    const live = turns();
    live.hear(heard(10, [], [[0, 0]]));
    const first = live.hear(heard(15, [], [[0, 0]]));
    expect(first).toEqual([{ voice: 0, start: 0, end: 13.5 }]);
    expect(live.open()).toEqual([{ voice: 0, start: 13.5, end: 15 }]);
    // The one segment of it all comes at the end: only what follows the cut is new.
    expect(live.hear(heard(20, [[0, 18, 0]]))).toEqual([{ voice: 0, start: 13.5, end: 18 }]);
  });

  it("finds the quietest moment", () => {
    const samples = new Int16Array(16_000).fill(900);
    samples.fill(0, 8_000, 9_600);
    expect(quietestMoment(samples)).toBeCloseTo(0.55, 2);
  });
});
