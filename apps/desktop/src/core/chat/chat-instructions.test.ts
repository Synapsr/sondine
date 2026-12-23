import { describe, expect, it } from "vitest";
import { chatInstructions, withFocus } from "./chat-instructions";

describe("the agent's focus", () => {
  it("sends the user's words alone without a focus", () => {
    expect(withFocus("Qu'a dit Camille ?", null)).toBe("Qu'a dit Camille ?");
    expect(withFocus("Qu'a dit Camille ?", undefined)).toBe("Qu'a dit Camille ?");
  });

  it("names where the user is looking as a place to start, not a limit", () => {
    const sent = withFocus("Résume", { kind: "episode", episodeId: 42 });
    expect(sent).toContain("episodeId 42");
    expect(sent).toContain("read other conversations when the question needs them");
    expect(sent.endsWith("\n\nRésume")).toBe(true);
    expect(withFocus("x", { kind: "day", day: "2026-11-19" })).toContain("the day 2026-11-19");
    expect(withFocus("x", { kind: "person", personId: 7 })).toContain("personId 7");
  });
});

describe("the agent's instructions", () => {
  const text = chatInstructions("Europe/Paris", Date.UTC(2026, 11, 23, 13, 0, 0));

  it("asks for a passage by its bounds, never its words retyped, and only when the words are asked", () => {
    expect(text).toContain("sondine://excerpt/<episodeId>?from=<startMs>&to=<endMs>");
    expect(text).toContain("never retype them");
    expect(text).toContain("When the user asks for a summary, write a summary and no excerpt");
  });

  it("points at a search within one conversation before reading windows around it", () => {
    expect(text).toContain("search_transcripts with its episodeId first");
    expect(text).toContain("at most 30 minutes apart");
  });
});
