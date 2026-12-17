import type { DictationKeyTraceInput } from "@sondine/api";
import { describe, expect, it } from "vitest";
import { dictationKeyLines, KEY_LINES_PER_MINUTE } from "./dictation-key-lines";

const reader = () => {
  const passed: DictationKeyTraceInput[] = [];
  let now = 0;
  const lines = dictationKeyLines({ pass: (input) => passed.push(input), now: () => now });
  return { lines, passed, at: (ms: number) => (now = ms) };
};

describe("the dictation helper's stderr", () => {
  it("passes known categories, split anywhere across chunks", () => {
    const { lines, passed } = reader();
    lines.push("sondine-dictation: press-sh");
    lines.push(Buffer.from("ort\nsondine-dictation: tap-remade\n"));
    expect(passed).toEqual([
      { category: "press-short", dropped: 0 },
      { category: "tap-remade", dropped: 0 },
    ]);
  });

  it("never passes other text, an unknown category or a line too long", () => {
    const { lines, passed } = reader();
    lines.push("bonjour, ceci est dicté\n");
    lines.push("sondine-dictation: bonjour\n");
    lines.push(`sondine-dictation: press-short${"x".repeat(200)}\n`);
    // A long line ending like a category is skipped whole.
    lines.push(`${"é".repeat(80)}sondine-dictation: press-short\n`);
    lines.push("sondine-dictation: press-spoiled\n");
    expect(passed).toEqual([{ category: "press-spoiled", dropped: 0 }]);
  });

  it("passes 60 a minute, and says how many it dropped with the next one", () => {
    const { lines, passed, at } = reader();
    for (let index = 0; index < KEY_LINES_PER_MINUTE + 25; index++) {
      lines.push("sondine-dictation: press-spoiled\n");
    }
    expect(passed).toHaveLength(KEY_LINES_PER_MINUTE);
    at(60_000);
    lines.push("sondine-dictation: tap-reenabled\n");
    expect(passed.at(-1)).toEqual({ category: "tap-reenabled", dropped: 25 });
  });
});
