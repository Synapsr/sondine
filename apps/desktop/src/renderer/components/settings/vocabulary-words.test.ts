import { describe, expect, it } from "vitest";
import { parseWords } from "./vocabulary-words";

describe("parseWords", () => {
  it("takes several words typed between commas, without notes", () => {
    expect(parseWords(" Sondine, Graphical ,, Hex", false)).toEqual([
      { word: "Sondine", note: null },
      { word: "Graphical", note: null },
      { word: "Hex", note: null },
    ]);
  });

  it("reads a file a word a line, « mot, note » for a note", () => {
    expect(
      parseWords("Sondine, le nom de mon app\n\nHex\r\nLumy, un projet, le mien", true),
    ).toEqual([
      { word: "Sondine", note: "le nom de mon app" },
      { word: "Hex", note: null },
      { word: "Lumy", note: "un projet, le mien" },
    ]);
  });
});
