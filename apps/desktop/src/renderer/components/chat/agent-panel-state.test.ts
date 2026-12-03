import { describe, expect, it } from "vitest";
import {
  discussionOnOpen,
  focusKey,
  limitedByDefault,
  opensOnNote,
  screenFocus,
} from "./agent-panel-state";

describe("where ⌘J opens the agent", () => {
  const episode = (episodeId: number) => ({ kind: "episode" as const, episodeId });

  it("limits a new discussion to the conversation on screen, and nothing else by default", () => {
    expect(limitedByDefault(screenFocus("/episode/42", {}))).toBe(true);
    expect(limitedByDefault(screenFocus("/", { day: "2026-11-30" }))).toBe(false);
    expect(limitedByDefault(screenFocus("/people/7", {}))).toBe(false);
    // Elsewhere (search, settings) the discussion is about everything.
    expect(screenFocus("/search", {})).toBeNull();
    expect(limitedByDefault(null)).toBe(false);
  });

  it("starts a new discussion from a conversation the one shown is not about", () => {
    // Nothing shown yet: a new one.
    expect(discussionOnOpen(null, episode(42))).toBeNull();
    // The discussion shown started on another conversation, or everywhere, or nobody knows.
    expect(discussionOnOpen({ id: 3, focus: focusKey(episode(7)) }, episode(42))).toBeNull();
    expect(discussionOnOpen({ id: 3, focus: focusKey(null) }, episode(42))).toBeNull();
    expect(discussionOnOpen({ id: 3, focus: null }, episode(42))).toBeNull();
    // The one about this conversation stays.
    expect(discussionOnOpen({ id: 3, focus: focusKey(episode(42)) }, episode(42))).toBe(3);
  });

  it("keeps the discussion shown anywhere but a conversation", () => {
    const shown = { id: 3, focus: focusKey(episode(7)) };
    expect(discussionOnOpen(shown, null)).toBe(3);
    expect(discussionOnOpen(shown, { kind: "day", day: "2026-11-30" })).toBe(3);
    expect(discussionOnOpen(shown, { kind: "person", personId: 9 })).toBe(3);
  });

  it("tells foci apart by what they are about", () => {
    expect(focusKey(episode(42))).toBe(focusKey({ kind: "episode", episodeId: 42 }));
    expect(focusKey(episode(42))).not.toBe(focusKey({ kind: "person", personId: 42 }));
    expect(focusKey({ kind: "day", day: "2026-11-30" })).toBe("day:2026-11-30");
  });
});

describe("the agent's note", () => {
  it("opens the panel on a note not read yet, and only then", () => {
    const note = {
      day: "2026-12-03",
      postedAtMs: 1,
      read: false,
      counts: { today: 1, overdue: 0, waiting: 0 },
    };
    expect(opensOnNote(note)).toBe(true);
    expect(opensOnNote({ ...note, read: true })).toBe(false);
    expect(opensOnNote(null)).toBe(false);
  });
});
