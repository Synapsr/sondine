import { describe, expect, it } from "vitest";
import { dictationActions } from "./dictation-actions";

// A row of Dictées (ADR 056): « Copier » only with the episode's text, read
// again from core; a dictation not transcribed yet, its audio kept, offers
// « Transcrire » (Téo, 0.19.0: a cancelled dictation showed « Copier » and
// nothing could be done). What « Transcrire » made is copied as core gives
// it, never again from the page: one deleted meanwhile is not copied.

const item = (text: string, audioGone = false) => ({ text, audioGone });

describe("a dictation's actions", () => {
  it("copies a dictation that has a text", () => {
    expect(dictationActions(item("Penser au pain."), null)).toEqual({
      copy: true,
      transcribe: false,
    });
  });

  it("transcribes one without text, once, and never copies the page's own text", () => {
    expect(dictationActions(item(""), null)).toEqual({ copy: false, transcribe: true });
    expect(dictationActions(item(""), "Penser au pain.")).toEqual({
      copy: false,
      transcribe: false,
    });
  });

  it("offers nothing for one whose audio is gone and has no text", () => {
    expect(dictationActions(item("", true), null)).toEqual({ copy: false, transcribe: false });
  });
});
