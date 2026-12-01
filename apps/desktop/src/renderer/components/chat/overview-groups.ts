import type { ChatDiscussionSummary } from "@sondine/api";
import { dayOf } from "../../lib/day";

// The agent panel's overview (Téo, 2026-12-01): every discussion, newest
// first, under the day it was last written in.

export interface OverviewGroup {
  /** The local day, YYYY-MM-DD. */
  readonly day: string;
  readonly discussions: readonly ChatDiscussionSummary[];
}

/** Discussions by the day of their last message, newest day and discussion first. */
export function overviewGroups(
  discussions: readonly ChatDiscussionSummary[],
  day: (ms: number) => string = dayOf,
): OverviewGroup[] {
  const groups = new Map<string, ChatDiscussionSummary[]>();
  for (const discussion of discussions.toSorted((a, b) => b.updatedAtMs - a.updatedAtMs)) {
    const key = day(discussion.updatedAtMs);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [discussion]);
    else group.push(discussion);
  }
  return [...groups].map(([key, items]) => ({ day: key, discussions: items }));
}
