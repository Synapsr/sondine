import { describe, expect, it } from "vitest";
import { formatHeardAs, parseHeardAs, parseWords } from "./vocabulary-words";

describe("parseWords", () => {
  it("reads a file a word a line, « mot, note » for a note", () => {
    expect(parseWords("Sondine, le nom de mon app\n\nHex\r\nLumy, un projet, le mien")).toEqual([
      { word: "Sondine", note: "le nom de mon app" },
      { word: "Hex", note: null },
      { word: "Lumy", note: "un projet, le mien" },
    ]);
  });
});

describe("parseHeardAs", () => {
  it("takes the forms between commas, once each without case or accents, never the word", () => {
    expect(
      parseHeardAs(" le  Qualify, ,LE QUALIFY, le Califeuil, localify, le Câlifeuil", "Localify"),
    ).toEqual(["le Qualify", "le Califeuil"]);
  });

  it("keeps 10 forms of 100 characters at most, and shows them back between commas", () => {
    const forms = Array.from({ length: 12 }, (_, index) => `forme ${index}`);
    expect(parseHeardAs(forms.join(","), "mot")).toHaveLength(10);
    expect(parseHeardAs("a".repeat(120), "mot")[0]).toHaveLength(100);
    expect(formatHeardAs(["le Qualify", "le Califeuil"])).toBe("le Qualify, le Califeuil");
  });
});
