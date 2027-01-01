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
  it("joins a voice's segments under half a second apart, and ends the turn after", () => {
    const live = turns();
    expect(live.hear(heard(2.2, [[0, 2, 0]]))).toEqual([]);
    expect(live.hear(heard(4.1, [[2.3, 4, 0]]))).toEqual([]);
    expect(live.open()).toEqual([{ voice: 0, start: 0, end: 4 }]);
    expect(live.hear(heard(4.6))).toEqual([{ voice: 0, start: 0, end: 4 }]);
    expect(live.open()).toEqual([]);
  });

  it("keeps two voices apart when they speak at once", () => {
    const live = turns();
    const done = live.hear(
      heard(6, [
        [0, 3, 0],
        [2, 5, 1],
      ]),
    );
    expect(done).toEqual([
      { voice: 0, start: 0, end: 3 },
      { voice: 1, start: 2, end: 5 },
    ]);
  });

  it("starts another turn past ten seconds, and drops what is too short to read", () => {
    const live = turns();
    const done = live.hear(
      heard(20, [
        [0, 8, 0],
        [8.2, 12, 0],
        [14, 14.1, 1],
      ]),
    );
    expect(done).toEqual([
      { voice: 0, start: 0, end: 8 },
      { voice: 0, start: 8.2, end: 12 },
    ]);
  });

  it("shows who speaks before the segment ends, and gives it once", () => {
    const live = turns();
    expect(live.hear(heard(3, [], [[1, 2]]))).toEqual([]);
    expect(live.open()).toEqual([{ voice: 2, start: 1, end: 3 }]);
    expect(live.hear(heard(6, [[1, 5, 2]]))).toEqual([{ voice: 2, start: 1, end: 5 }]);
  });

  it("cuts a voice that never pauses, and loses none of it", () => {
    const live = turns();
    live.hear(heard(10, [], [[0, 0]]));
    const first = live.hear(heard(15, [], [[0, 0]]));
    expect(first).toEqual([{ voice: 0, start: 0, end: 13.5 }]);
    expect(live.open()).toEqual([{ voice: 0, start: 13.5, end: 15 }]);
    // The one segment of it all comes at the end: only what follows the cut is new.
    expect(live.hear(heard(19, [[0, 18, 0]]))).toEqual([{ voice: 0, start: 13.5, end: 18 }]);
  });

  it("finds the quietest moment", () => {
    const samples = new Int16Array(16_000).fill(900);
    samples.fill(0, 8_000, 9_600);
    expect(quietestMoment(samples)).toBeCloseTo(0.55, 2);
  });
});
