import { describe, expect, it } from "vitest";
import { dictationNotes } from "./dictation-changes";

// Status.dictations grows for a dictation kept, transcribed, edited or given
// its text back, never for episodes that hold none (Codex's review of #75).

describe("dictationNotes", () => {
  it("grows the count only when a dictation is among the episodes touched", () => {
    const dictations = new Set([7]);
    let bumps = 0;
    const notes = dictationNotes(
      (ids) => ids.some((id) => dictations.has(id)),
      () => {
        bumps += 1;
      },
    );
    // A pass about a conversation: nothing of the history moved.
    notes.touched([3, 4]);
    expect(bumps).toBe(0);
    // The first dictation Hex kept, then its transcript, then an edit of it.
    notes.touched([7]);
    notes.touched([7]);
    notes.touched([7]);
    // An undo may give its original text back.
    notes.maybe();
    expect(bumps).toBe(4);
  });
});
