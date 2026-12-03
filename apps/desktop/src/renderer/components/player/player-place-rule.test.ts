import { describe, expect, it } from "vitest";
import { isListeningPage, playerShown } from "./player-place-rule";

// When the player shows: on a conversation or a person once something is
// loaded; elsewhere while something plays, or right after it was paused on
// that page; never otherwise.

const loaded = (status: "loading" | "playing" | "paused" | "ended" | "error") => ({
  episodeId: 7,
  status,
});

describe("when the player shows", () => {
  it("shows on a conversation and a person, playing or not", () => {
    expect(isListeningPage("/episode/7")).toBe(true);
    expect(isListeningPage("/people/3")).toBe(true);
    expect(isListeningPage("/people")).toBe(false);
    expect(playerShown("/episode/7", loaded("paused"), null)).toBe(true);
    expect(playerShown("/people/3", loaded("playing"), null)).toBe(true);
  });

  it("shows elsewhere while something plays", () => {
    expect(playerShown("/", loaded("playing"), null)).toBe(true);
    expect(playerShown("/calendar", loaded("loading"), null)).toBe(true);
  });

  it("stays after a pause on that page, and goes once the page changes", () => {
    expect(playerShown("/", loaded("paused"), "/")).toBe(true);
    expect(playerShown("/commitments", loaded("paused"), "/")).toBe(false);
    // Paused on a conversation, then away: nothing follows.
    expect(playerShown("/", loaded("paused"), "/episode/7")).toBe(false);
  });

  it("never shows with nothing loaded, or a failure away from the conversation", () => {
    expect(playerShown("/episode/7", { episodeId: null, status: "idle" }, null)).toBe(false);
    expect(playerShown("/", loaded("error"), null)).toBe(false);
  });
});
