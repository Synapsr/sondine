import type { DictationShortcut } from "@sondine/api";
import { describe, expect, it } from "vitest";
import { withShortcut } from "./dictate-shortcut";

// Several shortcuts start the dictation (Téo: « FN et aussi l'option du
// clavier droit »): each once, changed in place or added at the end.

const fn: DictationShortcut = { kind: "key", key: "fn" };
const rightOption: DictationShortcut = { kind: "key", key: "right-option" };
const chord = {
  kind: "chord",
  keyCode: 49,
  modifiers: ["control", "option"],
} satisfies DictationShortcut;

describe("the dictation's shortcuts", () => {
  it("add one at the end, or change one in place", () => {
    expect(withShortcut([fn], rightOption, 1)).toEqual([fn, rightOption]);
    expect(withShortcut([fn, rightOption], chord, 0)).toEqual([chord, rightOption]);
  });

  it("never list one twice, whatever the modifiers' order", () => {
    expect(withShortcut([fn, rightOption], fn, 2)).toBeNull();
    expect(
      withShortcut([chord], { ...chord, modifiers: ["option" as const, "control" as const] }, 1),
    ).toBeNull();
    // Recording the same key again in its own place changes nothing.
    expect(withShortcut([fn, rightOption], fn, 0)).toEqual([fn, rightOption]);
  });
});
