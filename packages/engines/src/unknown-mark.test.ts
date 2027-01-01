import { describe, expect, it } from "vitest";
import type { AsrResult, AsrSegment } from "./contract.ts";
import { withoutUnknownMark, withoutUnknownMarks } from "./unknown-mark.ts";

const result = (segments: readonly AsrSegment[], text: string): AsrResult => ({
  requestId: "r",
  text,
  stop: "complete",
  segments,
  languages: [],
  provenance: {
    engineId: "parakeet-ultra",
    engineVersion: "1",
    runtime: "speech.cpp 0.9.3",
    adapterClass: "product",
    modelSha256: "0",
    config: {},
  },
  metrics: { audioMs: 1_000, computeMs: 10 },
});

const token = (text: string, startSec: number) => ({ startSec, endSec: startSec + 0.1, text });

describe("« ⁇ », Parakeet Ultra's guillemet", () => {
  it.each([
    ["Il a dit ⁇ bonjour ⁇.", "Il a dit bonjour."],
    ["⁇ Bonjour ⁇, dit-il.", "Bonjour, dit-il."],
    ["Il a dit ⁇bonjour⁇ hier", "Il a dit bonjour hier"],
    ["C'est ⁇ ⁇ tout", "C'est tout"],
    ["(⁇ oui ⁇)", "(oui)"],
    ["⁇", ""],
    ["Rien à ôter, ni  ici.", "Rien à ôter, ni  ici."],
  ])("leaves no mark and no double space: %s", (text, expected) => {
    expect(withoutUnknownMark(text)).toBe(expected);
  });

  it("leaves none in the timed pieces, whose texts still make the words", () => {
    const tokens = [
      token(" Il", 0),
      token(" a", 0.1),
      token(" dit", 0.2),
      token(" ⁇", 0.3),
      token("Bon", 0.4),
      token("jour", 0.5),
      token(" ⁇", 0.6),
      token(".", 0.7),
    ];
    const text = "Il a dit ⁇Bonjour ⁇.";
    const cleaned = withoutUnknownMarks(
      result([{ startSec: 0, endSec: 0.8, text, speaker: null, tokens }], text),
    );
    const [segment] = cleaned.segments;
    expect(cleaned.text).toBe("Il a dit Bonjour.");
    expect(segment?.text).toBe("Il a dit Bonjour.");
    expect(segment?.tokens.map((piece) => piece.text)).toEqual([
      " Il",
      " a",
      " dit",
      " Bon",
      "jour",
      ".",
    ]);
    expect(
      segment?.tokens
        .map((piece) => piece.text)
        .join("")
        .trim(),
    ).toBe(segment?.text);
    expect(segment?.tokens.map((piece) => piece.startSec)).toEqual([0, 0.1, 0.2, 0.4, 0.5, 0.7]);
  });

  it("drops a segment that held only it", () => {
    const cleaned = withoutUnknownMarks(
      result(
        [
          { startSec: 0, endSec: 0.5, text: "Oui.", speaker: null, tokens: [token(" Oui.", 0)] },
          { startSec: 0.5, endSec: 1, text: "⁇", speaker: null, tokens: [token(" ⁇", 0.5)] },
        ],
        "Oui. ⁇",
      ),
    );
    expect(cleaned.text).toBe("Oui.");
    expect(cleaned.segments.map((segment) => segment.text)).toEqual(["Oui."]);
  });

  it("returns the same result when there is none", () => {
    const plain = result(
      [{ startSec: 0, endSec: 1, text: "Oui.", speaker: null, tokens: [token(" Oui.", 0)] }],
      "Oui.",
    );
    expect(withoutUnknownMarks(plain)).toBe(plain);
  });
});
