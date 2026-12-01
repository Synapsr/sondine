import type { ChatDiscussionSummary } from "@sondine/api";
import { describe, expect, it } from "vitest";
import { overviewGroups } from "./overview-groups";

const discussion = (id: number, updatedAtMs: number): ChatDiscussionSummary => ({
  id,
  title: `Discussion ${id}`,
  provider: "claude",
  model: "opus",
  startedAtMs: updatedAtMs - 1_000,
  updatedAtMs,
  running: false,
  focus: null,
  limited: false,
});

describe("the overview of discussions", () => {
  it("groups them by the day last written in, newest day and discussion first", () => {
    const day = (ms: number) => (ms < 100 ? "2026-11-30" : "2026-12-01");
    const groups = overviewGroups(
      [discussion(1, 50), discussion(2, 150), discussion(3, 60), discussion(4, 120)],
      day,
    );
    expect(groups.map((group) => [group.day, group.discussions.map((d) => d.id)])).toEqual([
      ["2026-12-01", [2, 4]],
      ["2026-11-30", [3, 1]],
    ]);
  });

  it("has no group without discussions", () => {
    expect(overviewGroups([])).toEqual([]);
  });
});
