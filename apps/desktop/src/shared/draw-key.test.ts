import { parseDrawKey } from "@sondine/protocol";
import { describe, expect, it } from "vitest";
import {
  DRAW_KEY_CHOICES,
  drawKeyParts,
  drawKeyProblem,
  freeDrawKey,
  isDictationSoloKey,
} from "./draw-key";

const free = { dictationKeys: [], dictationChords: [], annotateShortcut: "Control+Alt+Mod+A" };

describe("the draw key (ADR 065)", () => {
  it("offers only keys the wire takes: modifiers alone, sides, Fn, combinations", () => {
    for (const choice of DRAW_KEY_CHOICES) expect(parseDrawKey(choice), choice).not.toBeNull();
    // ⌃ alone first: Téo's default (ADR 065).
    expect(DRAW_KEY_CHOICES[0]).toBe("control");
    for (const bad of ["a", "shift+a", "left-fn", "shift+left-shift", "", "space"]) {
      expect(parseDrawKey(bad), bad).toBeNull();
      expect(drawKeyProblem(bad, free), bad).toBe("invalid");
    }
  });

  it("writes a key as the window shows it", () => {
    expect(drawKeyParts("shift")).toEqual([{ symbol: "⇧", side: null }]);
    expect(drawKeyParts("right-option")).toEqual([{ symbol: "⌥", side: "right" }]);
    expect(drawKeyParts("control+option")).toEqual([
      { symbol: "⌃", side: null },
      { symbol: "⌥", side: null },
    ]);
  });

  it("takes ⇧ and a right-hand modifier when nothing else holds them", () => {
    expect(drawKeyProblem("shift", free)).toBeNull();
    expect(drawKeyProblem("right-option", free)).toBeNull();
    expect(drawKeyProblem("fn", free)).toBeNull();
  });

  it("refuses a key alone the dictation listens to, on a side that meets it", () => {
    const taken = { ...free, dictationKeys: ["right-option" as const, "fn" as const] };
    expect(drawKeyProblem("right-option", taken)).toBe("dictation");
    expect(drawKeyProblem("option", taken)).toBe("dictation");
    expect(drawKeyProblem("fn", taken)).toBe("dictation");
    expect(drawKeyProblem("left-option", taken)).toBeNull();
    expect(drawKeyProblem("shift", taken)).toBeNull();
  });

  it("refuses the modifiers of a dictation chord or of the capture key", () => {
    const taken = {
      ...free,
      dictationChords: [{ keyCode: 49, modifiers: ["control", "option"] as const }],
    };
    expect(drawKeyProblem("control+option", taken)).toBe("dictation");
    expect(drawKeyProblem("control+option+shift", taken)).toBeNull();
    expect(drawKeyProblem("command+option", { ...free, annotateShortcut: "Alt+Mod+D" })).toBe(
      "shortcut",
    );
    expect(drawKeyProblem("command+option", free)).toBeNull();
    expect(drawKeyProblem("command+option", { ...free, annotateShortcut: null })).toBeNull();
  });

  it("knows the dictation's keys alone", () => {
    expect(isDictationSoloKey("right-shift")).toBe(true);
    expect(isDictationSoloKey("left-shift")).toBe(false);
  });

  it("gives way to the first free key once annotating is turned on", () => {
    const taken = { ...free, dictationKeys: ["right-shift" as const] };
    expect(freeDrawKey("shift", taken)).toBe("control");
    // ⌃ meets a dictation on right ⌃: its left side, never the dictation's.
    const right = { ...free, dictationKeys: ["right-control" as const] };
    expect(freeDrawKey("control", right)).toBe("left-control");
    // Never the capture key's modifiers, nor a dictation's chord.
    expect(
      freeDrawKey("control", {
        ...right,
        dictationKeys: ["right-control" as const, "fn" as const],
        dictationChords: [{ modifiers: ["control"], keyCode: 49 }],
      }),
    ).toBe("shift");
    expect(freeDrawKey("right-option", taken)).toBe("right-option");
    expect(freeDrawKey(null, taken)).toBeNull();
  });
});
