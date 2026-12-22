import type { VoiceTurn } from "@sondine/engines";
import { describe, expect, it } from "vitest";
import { splitAtVoices } from "../src/asr/split-at-voices.ts";

const turn = (speaker: string, start: number, end: number): VoiceTurn => ({ speaker, start, end });

describe("splitAtVoices", () => {
  it("cuts a region where the main voice changes and keeps the floor through an overlap", () => {
    const pieces = splitAtVoices([{ start: 0, end: 10 }], [turn("a", 0, 6), turn("b", 5, 10)], 10);
    expect(pieces.map((p) => p.speaker)).toEqual(["a", "b"]);
    expect(pieces[0]?.end).toBeCloseTo(6);
  });

  it("joins a piece under half a second to the one before", () => {
    const pieces = splitAtVoices(
      [{ start: 0, end: 6 }],
      [turn("a", 0, 3), turn("b", 3, 3.2), turn("a", 3.2, 6)],
      6,
    );
    expect(pieces).toHaveLength(1);
    expect(pieces[0]?.speaker).toBe("a");
  });

  it("joins a short first piece to the next one, so nothing of the region is lost", () => {
    const pieces = splitAtVoices(
      [{ start: 0, end: 2 }],
      [turn("a", 0, 0.15), turn("b", 0.15, 2)],
      2,
    );
    expect(pieces).toEqual([{ start: 0, end: 2, speaker: "b" }]);
  });

  it("names no voice in a region nobody was heard in", () => {
    expect(splitAtVoices([{ start: 1, end: 2 }], [], 3)).toEqual([
      { start: 1, end: 2, speaker: "?" },
    ]);
  });
});
