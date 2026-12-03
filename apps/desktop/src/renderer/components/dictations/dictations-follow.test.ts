import { InfiniteQueryObserver, QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { followDictationRevision, forgetDictations, mayFetchNext } from "./dictations-follow";

// The history open while dictations come and go (Codex's review of #75):
// `Status.dictations` grows, the queries under the history read again.
// Keys shaped as oRPC's: the procedure's path, then its input.

const history = [["dictation", "history"]];
const pageKey = [["dictation", "history"], { type: "infinite", input: {} }];
const listKey = [["dictation", "history"], { type: "query", input: { limit: 1 } }];

type Page = { items: string[]; nextCursor: string | null };

/** A server of dictations, newest first, two by page. */
function server(initial: string[]) {
  const all = [...initial];
  return {
    all,
    page(cursor: number): Page {
      const items = all.slice(cursor, cursor + 2);
      return { items, nextCursor: cursor + 2 < all.length ? String(cursor + 2) : null };
    },
  };
}

function open(client: QueryClient, source: ReturnType<typeof server>) {
  return new InfiniteQueryObserver(client, {
    queryKey: pageKey,
    queryFn: async ({ pageParam }) => source.page(Number(pageParam)),
    initialPageParam: "0",
    getNextPageParam: (page: Page) => page.nextCursor ?? undefined,
    staleTime: Infinity,
  });
}

const shown = (observer: ReturnType<typeof open>) =>
  observer.getCurrentResult().data?.pages.flatMap((page) => page.items) ?? [];

describe("the history open while dictations come and go", () => {
  it("shows the first dictation Hex kept, in the list and for the sidebar", async () => {
    const client = new QueryClient();
    const source = server([]);
    const list = new QueryObserver(client, {
      queryKey: listKey,
      queryFn: async () => source.page(0),
      staleTime: Infinity,
    });
    const page = open(client, source);
    const off = [list.subscribe(() => undefined), page.subscribe(() => undefined)];
    await vi.waitFor(() => expect(list.getCurrentResult().data?.items).toEqual([]));
    source.all.unshift("hex-1");
    followDictationRevision(client, history, "0", "1");
    await vi.waitFor(() => expect(list.getCurrentResult().data?.items).toEqual(["hex-1"]));
    await vi.waitFor(() => expect(shown(page)).toEqual(["hex-1"]));
    for (const stop of off) stop();
  });

  it("reads every page loaded again when a dictation comes, with no gap nor double", async () => {
    const client = new QueryClient();
    const source = server(["d", "c", "b", "a"]);
    const page = open(client, source);
    const off = page.subscribe(() => undefined);
    await vi.waitFor(() => expect(shown(page)).toEqual(["d", "c"]));
    await page.fetchNextPage();
    expect(shown(page)).toEqual(["d", "c", "b", "a"]);
    source.all.unshift("e");
    followDictationRevision(client, history, "3", "4");
    await vi.waitFor(() => expect(shown(page)).toEqual(["e", "d", "c", "b"]));
    // The same count again reads nothing.
    const reads = client.getQueryCache().find({ queryKey: pageKey })?.state.dataUpdateCount;
    followDictationRevision(client, history, "4", "4");
    expect(client.getQueryCache().find({ queryKey: pageKey })?.state.dataUpdateCount).toBe(reads);
    off();
  });

  it("shows nothing of a deleted dictation at once, then reads the history again", async () => {
    const client = new QueryClient();
    const source = server(["secret", "kept"]);
    const page = open(client, source);
    const off = page.subscribe(() => undefined);
    await vi.waitFor(() => expect(shown(page)).toEqual(["secret", "kept"]));
    source.all.shift();
    forgetDictations(client, history);
    // Nothing old is shown, so nothing deleted can be copied, until core answers.
    expect(shown(page)).not.toContain("secret");
    await vi.waitFor(() => expect(shown(page)).toEqual(["kept"]));
    off();
  });

  it("never lets a scroll cancel a refresh: the next page waits for it", async () => {
    const client = new QueryClient();
    const source = server(["5", "4", "3", "2", "1"]);
    let hold: (() => void) | null = null;
    const page = new InfiniteQueryObserver(client, {
      queryKey: pageKey,
      queryFn: async ({ pageParam }) => {
        if (hold === null && source.all[0] === "6") {
          await new Promise<void>((resolve) => {
            hold = resolve;
          });
        }
        return source.page(Number(pageParam));
      },
      initialPageParam: "0",
      getNextPageParam: (last: Page) => last.nextCursor ?? undefined,
      staleTime: Infinity,
    });
    const off = page.subscribe(() => undefined);
    await vi.waitFor(() => expect(shown(page)).toEqual(["5", "4"]));
    await page.fetchNextPage();
    source.all.unshift("6");
    followDictationRevision(client, history, "1", "2");
    await vi.waitFor(() => expect(page.getCurrentResult().isFetching).toBe(true));
    // The bottom comes near while the refresh runs: no page is asked for.
    expect(mayFetchNext(page.getCurrentResult())).toBe(false);
    (hold as (() => void) | null)?.();
    await vi.waitFor(() => expect(page.getCurrentResult().isFetching).toBe(false));
    expect(mayFetchNext(page.getCurrentResult())).toBe(true);
    await page.fetchNextPage();
    expect(shown(page)).toEqual(["6", "5", "4", "3", "2", "1"]);
    off();
  });
});
