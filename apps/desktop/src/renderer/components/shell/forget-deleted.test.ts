import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { forgetDeleted } from "./forget-deleted";

// A screen open on the commitments (the Commitments screen, a journal) while
// their conversation is deleted from another window. Invented commitment,
// not from a transcript.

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

/** The commitments' words the window holds. */
function texts(client: QueryClient): string[] {
  const held = client.getQueryData<{ commitments: (typeof owed)[] }>(commitments);
  return held === undefined ? [] : held.commitments.map((commitment) => commitment.text);
}

describe("a deletion while the commitments are open", () => {
  it("empties the commitments under the open screen: nothing deleted is left to read", async () => {
    const client = new QueryClient();
    let reads = 0;
    // The screen's query, mounted: core answers without the deleted commitment.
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
    await vi.waitFor(() => expect(texts(client)).toHaveLength(1));
    forgetDeleted(client, { removed: [], reset: [journal], refetched: [] });
    // At once, the open screen holds nothing of it; then it reads again, without it.
    expect(observer.getCurrentResult().data).toBeUndefined();
    await vi.waitFor(() => expect(reads).toBe(2));
    expect(texts(client)).toEqual([]);
    expect(seen).toContain(undefined);
    unsubscribe();
  });

  it("left in the cache otherwise: removing alone keeps the open screen's copy", async () => {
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
