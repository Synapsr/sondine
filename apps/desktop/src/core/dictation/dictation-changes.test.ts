import { describe, expect, it } from "vitest";
import { dictationChanges } from "./dictation-changes";

// Status.dictations grows when a dictation is kept or transcribed, never
// for a pass or a publication that changed none (Codex's review of #75).

describe("dictationChanges", () => {
  it("grows the count only when the history's revision moved", () => {
    let revision = "0:0:0";
    let bumps = 0;
    const note = dictationChanges(
      () => revision,
      () => {
        bumps += 1;
      },
    );
    note();
    expect(bumps).toBe(0);
    // The first dictation Hex kept, then its transcript.
    revision = "1:10:0";
    note();
    revision = "1:12:1";
    note();
    // A pass about a conversation: nothing of the history moved.
    note();
    expect(bumps).toBe(2);
  });
});
