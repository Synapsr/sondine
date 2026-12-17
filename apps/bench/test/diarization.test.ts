import { describe, expect, it } from "vitest";
import { diarizationError, regionWords } from "../src/asr/diarization.ts";

const turn = (speaker: string, start: number, end: number) => ({ speaker, start, end });

describe("diarizationError", () => {
  it("maps speakers one to one, whatever their names", () => {
    const der = diarizationError(
      [turn("a", 0, 10), turn("b", 10, 20)],
      [turn("speaker_2", 0, 10), turn("speaker_1", 10, 20)],
      20,
    );
    expect(der.speech).toBeCloseTo(20);
    expect(der.missed + der.falseAlarm + der.confusion).toBeCloseTo(0);
  });

  it("counts overlap, misses, false alarms and confusion without a collar", () => {
    // a speaks 0–10 and b 5–15 (5 s of overlap); the hypothesis hears one voice 0–15 and noise 18–20.
    const der = diarizationError(
      [turn("a", 0, 10), turn("b", 5, 15)],
      [turn("x", 0, 15), turn("y", 18, 20)],
      20,
    );
    expect(der.speech).toBeCloseTo(20);
    expect(der.missed).toBeCloseTo(5);
    expect(der.falseAlarm).toBeCloseTo(2);
    // x maps to a (10 s matched); b's 5 s alone go to x: confusion.
    expect(der.confusion).toBeCloseTo(5);
  });
});

describe("regionWords", () => {
  it("joins tokens into words at spaces", () => {
    const { words, interpolated } = regionWords({
      start: 0,
      end: 2,
      text: "bonjour à tous",
      tokens: [
        { text: " bon", start: 0, end: 0.3 },
        { text: "jour", start: 0.3, end: 0.6 },
        { text: " à", start: 0.7, end: 0.8 },
        { text: " tous", start: 1, end: 1.4 },
      ],
    });
    expect(interpolated).toBe(false);
    expect(words).toEqual([
      { text: "bonjour", start: 0, end: 0.6 },
      { text: "à", start: 0.7, end: 0.8 },
      { text: "tous", start: 1, end: 1.4 },
    ]);
  });

  it("spreads untimed words over the region by length", () => {
    const { words, interpolated } = regionWords({ start: 0, end: 4, text: "aaa a" });
    expect(interpolated).toBe(true);
    expect(words[0]?.end).toBeCloseTo(4 * (4 / 6));
    expect(words[1]?.end).toBeCloseTo(4);
  });
});
