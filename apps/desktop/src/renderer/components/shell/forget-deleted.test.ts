import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { followUpDraft, organize } from "@sondine/core/organize";
import { describe, expect, it, vi } from "vitest";
import { forgetDeleted } from "./forget-deleted";

// P2 of #67: « Votre journée » open, its conversation deleted from another
// window. Invented commitment, not from a transcript.

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 3, 8);
const journal = ["journal"];
const commitments = [...journal, "commitments", { input: { status: "open", days: 30 } }];
const owed = {
  status: "open" as const,
  due: null,
  startMs: NOW - 9 * DAY,
  who: { self: false },
  to: { self: true },
  text: "Envoyer les photos du chantier",
};

/** The follow-ups the note's cards would offer from what the window holds. */
function drafts(client: QueryClient): string[] {
  const held = client.getQueryData<{ commitments: (typeof owed)[] }>(commitments);
  if (held === undefined) return [];
  return organize(held.commitments, "2026-12-03", NOW).waiting.flatMap((commitment) => {
    const draft = followUpDraft(commitment.text, [], null, "fr");
    return draft === null ? [] : [draft];
  });
}

describe("a deletion while the agent's note is open", () => {
  it("empties the commitments under the open note: no follow-up is left to copy", async () => {
    const client = new QueryClient();
    let reads = 0;
    // The note's query, mounted: core answers without the deleted commitment.
    const observer = new QueryObserver(client, {
      queryKey: commitments,
      queryFn: async () => {
        reads += 1;
        return { commitments: reads === 1 ? [owed] : [] };
      },
      staleTime: Infinity,
    });
    const seen: unknown[] = [];
    const unsubscribe = observer.subscribe((result) => seen.push(result.data));
    await vi.waitFor(() => expect(drafts(client)).toHaveLength(1));
    forgetDeleted(client, { removed: [], reset: [journal], refetched: [] });
    // At once, the open note holds nothing of it; then it reads again, without it.
    expect(observer.getCurrentResult().data).toBeUndefined();
    await vi.waitFor(() => expect(reads).toBe(2));
    expect(drafts(client)).toEqual([]);
    expect(seen).toContain(undefined);
    unsubscribe();
  });

  it("left in the cache otherwise: removing alone keeps the open note's copy (the bug)", async () => {
    const client = new QueryClient();
    const observer = new QueryObserver(client, {
      queryKey: commitments,
      queryFn: async () => ({ commitments: [owed] }),
      staleTime: Infinity,
    });
    const unsubscribe = observer.subscribe(() => {});
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toBeDefined());
    forgetDeleted(client, { removed: [journal], reset: [], refetched: [] });
    expect(observer.getCurrentResult().data).toBeDefined();
    unsubscribe();
  });
});
