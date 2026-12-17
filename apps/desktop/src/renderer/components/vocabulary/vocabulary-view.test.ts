import { describe, expect, it } from "vitest";
import { lessonsOf, vocabularyRows, wordKey } from "./vocabulary-view";

// After a correction: a name learned shows « Voir le vocabulaire », a name
// not heard offers « Ajouter »; the dialog shows the word first, marked.

describe("the toasts of a correction", () => {
  it("gives a name learned the way to the Vocabulary", () => {
    expect(lessonsOf({ learned: ["Téo"], unheard: [] })).toEqual([
      { kind: "learned", words: ["Téo"], action: "show" },
    ]);
  });

  it("offers to add a name not heard, one toast each", () => {
    expect(lessonsOf({ learned: [], unheard: ["Sondine", "Lumy"] })).toEqual([
      { kind: "unheard", word: "Sondine", action: "add" },
      { kind: "unheard", word: "Lumy", action: "add" },
    ]);
  });

  it("says nothing when the correction taught nothing", () => {
    expect(lessonsOf({ learned: [], unheard: [] })).toEqual([]);
  });
});

describe("the Vocabulary's dialog", () => {
  const list = {
    words: [
      { id: 1, word: "Graphical", note: null, heardAs: [] },
      { id: 2, word: "Sondine", note: "le nom de mon app", heardAs: [] },
      { id: 3, word: "Téo", note: null, heardAs: [] },
    ],
    people: ["Camille"],
  };

  it("shows the marked word first, with its note", () => {
    const { rows } = vocabularyRows(list, ["Sondine"]);
    expect(rows.map((row) => [row.word, row.marked])).toEqual([
      ["Sondine", true],
      ["Graphical", false],
      ["Téo", false],
    ]);
    expect(rows[0]?.note).toBe("le nom de mon app");
  });

  it("finds the word without case or accents", () => {
    const { rows } = vocabularyRows(list, ["teo"]);
    expect(rows[0]).toMatchObject({ word: "Téo", marked: true, learnedOnly: false });
  });

  it("marks a person's name rather than repeating it", () => {
    const { rows, people } = vocabularyRows(list, ["Camille"]);
    expect(rows.some((row) => row.marked)).toBe(false);
    expect(people).toEqual([{ name: "Camille", marked: true }]);
  });

  it("shows a spelling learned outside the list first, to add", () => {
    const { rows } = vocabularyRows(list, ["Kamel", "Kamel"]);
    expect(rows[0]).toEqual({ word: "Kamel", note: null, marked: true, learnedOnly: true });
    expect(rows).toHaveLength(4);
  });

  it("keeps the list as it is without a word to mark", () => {
    expect(vocabularyRows(list, []).rows.map((row) => row.word)).toEqual([
      "Graphical",
      "Sondine",
      "Téo",
    ]);
  });

  it("compares spellings as the list does", () => {
    expect(wordKey("Téo")).toBe(wordKey("TEO"));
  });
});
