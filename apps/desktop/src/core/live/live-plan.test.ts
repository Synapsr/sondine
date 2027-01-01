import { describe, expect, it } from "vitest";
import type { LiveUnit } from "../analysis/requests";
import { voicedUnits } from "./live-plan";

const RATE = 16_000;
const RUN = 1;
const span = (from: number, to: number) => ({ from: from * RATE, to: to * RATE });
const turn = (from: number, to: number, voice: number) => ({
  trackRunId: RUN,
  voice,
  ...span(from, to),
});
const sentence: LiveUnit = {
  trackRunId: RUN,
  trackKey: "app:zoom",
  sampleRate: RATE,
  sampleStart: 0,
  sampleEnd: 20 * RATE,
  key: "1:0:320000",
};
/** Speech from 1.5 s to 19.2 s, the rest is roll. */
const speech = [span(1.5, 19.2)];
const plan = (state: "heard" | "pending" | "none", ...turns: ReturnType<typeof turn>[]) =>
  voicedUnits(sentence, state, turns, span(0, 20), speech).map(
    ({ sampleStart, sampleEnd, voice }) => [sampleStart / RATE, sampleEnd / RATE, voice ?? null],
  );

describe("what is read of a sentence", () => {
  it("is its turns, and no short stretch they leave", () => {
    expect(plan("heard", turn(1.6, 8, 1), turn(9.5, 18, 2))).toEqual([
      [1.6, 8, 1],
      [9.5, 18, 2],
    ]);
  });

  it("is also two seconds and more of speech nobody was given", () => {
    expect(plan("heard", turn(1.6, 8, 1), turn(12, 16, 2))).toEqual([
      [1.6, 8, 1],
      [12, 16, 2],
      [8, 12, null],
      [16, 19.2, null],
    ]);
    // Not while its voices may still come.
    expect(plan("pending", turn(1.6, 8, 1))).toEqual([[1.6, 8, 1]]);
  });

  it("is all of it when nobody was told apart, and the rest when voices are late", () => {
    expect(plan("heard")).toEqual([[0, 20, null]]);
    expect(plan("none", turn(1.6, 8, 1), turn(8.3, 15, 2))).toEqual([
      [1.6, 8, 1],
      [8.3, 15, 2],
      [0, 1.6, null],
      [15, 20, null],
    ]);
  });
});
