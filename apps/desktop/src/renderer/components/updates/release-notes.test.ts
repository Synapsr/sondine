import { describe, expect, it } from "vitest";
import { readReleaseNotes } from "./release-notes";

// Invented notes, in CHANGELOG.md's shape (CONTRIBUTING.md).
const NAMED = `Hear it: listen to a conversation again, find a word, and see who spoke.

### New

#### Listen again

Play any conversation from its page.

#### Find a word

- Type it in Search.
- Its line lights up.

### Fixed

A wrong date on Today is right again.`;

describe("a version's notes", () => {
  it("read its name, summary and changes by kind, as the site's changelog shows them", () => {
    expect(readReleaseNotes(NAMED)).toEqual({
      title: "Hear it",
      summary: "Listen to a conversation again, find a word, and see who spoke.",
      groups: [
        {
          title: "New",
          changes: [
            { title: "Listen again", text: "Play any conversation from its page." },
            { title: "Find a word", text: "- Type it in Search.\n- Its line lights up." },
          ],
        },
        {
          title: "Fixed",
          changes: [{ title: null, text: "A wrong date on Today is right again." }],
        },
      ],
    });
  });

  it("have no name when the summary does not open with a few words and a colon", () => {
    const plain = readReleaseNotes("Update and restart in one click: fewer steps than ever.");
    expect(plain.title).toBeNull();
    expect(plain.summary).toBe("Update and restart in one click: fewer steps than ever.");
    expect(readReleaseNotes("Calls by their name, and a reminder.").title).toBeNull();
  });

  it("are empty when the build has none", () => {
    expect(readReleaseNotes("")).toEqual({ title: null, summary: null, groups: [] });
  });
});
