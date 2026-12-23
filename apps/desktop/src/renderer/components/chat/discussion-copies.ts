import { matchQuery, type QueryClient, type QueryKey } from "@tanstack/react-query";

// What the window holds of discussions (ADR 027): their answers
// (`chat.watch`) and the excerpts Sondine wrote for them (`chat.excerpt`).
// Wherever core erases discussions (a deletion, a person deleted or merged,
// the discussion turned off or deleted), the window forgets both, so no card
// still on screen shows or copies an erased word. An excerpt is the
// transcript's own words: whenever the window reads the episodes again (a
// voice named, a sentence corrected, a transcript made again), it reads its
// excerpts again too.

interface KeyOf {
  key(): QueryKey;
}

/** The keys of a discussion's copies, from the window's oRPC utilities. */
export function discussionKeys(utils: {
  readonly chat: { readonly watch: KeyOf; readonly excerpt: KeyOf };
}): readonly QueryKey[] {
  return [utils.chat.watch.key(), utils.chat.excerpt.key()];
}

/** Drops every copy of the discussions: shown again only once read again. */
export function forgetDiscussions(client: QueryClient, keys: readonly QueryKey[]): void {
  for (const queryKey of keys) client.removeQueries({ queryKey });
}

/**
 * Reads the excerpts again each time an episode query is invalidated, from
 * any of the places that invalidate episodes; returns what stops it.
 */
export function followEpisodes(
  client: QueryClient,
  keys: { readonly episodes: QueryKey; readonly excerpt: QueryKey },
): () => void {
  let queued = false;
  return client.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "invalidate") return;
    if (!matchQuery({ queryKey: keys.episodes }, event.query) || queued) return;
    // One read again for the many episode queries one change invalidates.
    queued = true;
    queueMicrotask(() => {
      queued = false;
      void client.invalidateQueries({ queryKey: keys.excerpt });
    });
  });
}
