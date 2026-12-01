import type { ChatToolUse } from "@sondine/api";
import { describe, expect, it } from "vitest";
import { toolTarget } from "./tool-target";

const read = (overrides: Partial<ChatToolUse>): ChatToolUse => ({
  id: "t1",
  tool: "get_episode",
  state: "done",
  failure: null,
  query: null,
  episodeId: 42,
  fromMs: null,
  personId: null,
  itemId: null,
  day: null,
  results: 100,
  ...overrides,
});

describe("a read's « ouvrir »", () => {
  it("opens a conversation read, at the window read", () => {
    expect(toolTarget(read({}), null)).toEqual({ episodeId: 42, atMs: null });
    expect(
      toolTarget(read({ fromMs: 1_800_000_000_000 }), { kind: "day", day: "2026-11-30" }),
    ).toEqual({
      episodeId: 42,
      atMs: 1_800_000_000_000,
    });
  });

  it("is not offered for a failed or unfinished read, whose id may be wrong", () => {
    expect(toolTarget(read({ state: "failed", failure: "too-long" }), null)).toBeNull();
    expect(toolTarget(read({ state: "running" }), null)).toBeNull();
    expect(toolTarget(read({ episodeId: null }), null)).toBeNull();
  });

  it("is not offered for the conversation already on screen, where it would open nothing", () => {
    expect(toolTarget(read({}), { kind: "episode", episodeId: 42 })).toBeNull();
    expect(toolTarget(read({}), { kind: "episode", episodeId: 7 })).toEqual({
      episodeId: 42,
      atMs: null,
    });
  });
});
