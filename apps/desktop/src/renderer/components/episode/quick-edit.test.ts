import { describe, expect, it } from "vitest";
import { editKey, opensEditor, wordRange } from "./quick-edit";

// Double-click a sentence: its field opens in place, the word selected; ↩
// keeps the correction, Esc cancels it.

const plain = { shiftKey: false, metaKey: false, ctrlKey: false, altKey: false };

describe("the word a double-click selected", () => {
  it("is the range the selection covers", () => {
    expect(wordRange("Théo t'as passé le dossier", 0, 4)).toEqual({ start: 0, end: 4 });
  });

  it("leaves out the spaces the selection took along", () => {
    expect(wordRange("salut Théo ça va", 5, 11)).toEqual({ start: 6, end: 10 });
  });

  it("reads a backward range the same way", () => {
    expect(wordRange("salut Théo", 10, 6)).toEqual({ start: 6, end: 10 });
  });

  it("stays within the text", () => {
    expect(wordRange("Théo", -3, 40)).toEqual({ start: 0, end: 4 });
  });

  it("puts the caret where a selection of spaces only starts", () => {
    expect(wordRange("a   b", 1, 4)).toEqual({ start: 4, end: 4 });
  });
});

describe("keys in the sentence's field", () => {
  it("keeps the correction on Return", () => {
    expect(editKey({ key: "Enter", shiftKey: false, isComposing: false })).toBe("save");
  });

  it("cancels it on Escape", () => {
    expect(editKey({ key: "Escape", shiftKey: false, isComposing: false })).toBe("cancel");
  });

  it("leaves ⇧↩ to the field, and every other key", () => {
    expect(editKey({ key: "Enter", shiftKey: true, isComposing: false })).toBeNull();
    expect(editKey({ key: "a", shiftKey: false, isComposing: false })).toBeNull();
  });

  it("leaves Return and Escape to an input method choosing a word", () => {
    expect(editKey({ key: "Enter", shiftKey: false, isComposing: true })).toBeNull();
    expect(editKey({ key: "Escape", shiftKey: false, isComposing: true })).toBeNull();
  });
});

describe("a double-click on a sentence", () => {
  it("opens it where « Corriger » is offered", () => {
    expect(opensEditor(plain, true, false)).toBe(true);
  });

  it("only selects the word where the sentence cannot be corrected", () => {
    expect(opensEditor(plain, false, false)).toBe(false);
  });

  it("leaves sentences chosen for deletion to their bar", () => {
    expect(opensEditor(plain, true, true)).toBe(false);
  });

  it("leaves a modifier to the text selection", () => {
    for (const key of ["shiftKey", "metaKey", "ctrlKey", "altKey"] as const) {
      expect(opensEditor({ ...plain, [key]: true }, true, false)).toBe(false);
    }
  });
});
