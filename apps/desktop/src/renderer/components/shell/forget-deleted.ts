import type { QueryClient, QueryKey } from "@tanstack/react-query";

// What a window forgets when something is deleted (`Status.deletions`), apart
// from the hook that watches for it, so it reads without a window: the
// queries that may hold deleted words go at once (nothing of them shows,
// not even « Votre journée »'s cards and their follow-up to copy, ADR 027
// amended 2026-12-03), and lists are read again.

export interface DeletionKeys {
  /** Dropped: shown again only once read again. */
  readonly removed: readonly QueryKey[];
  /** Emptied under what shows them, then read again: a screen open on them shows nothing old meanwhile. */
  readonly reset: readonly QueryKey[];
  /** Read again, keeping what they show meanwhile. */
  readonly refetched: readonly QueryKey[];
}

export function forgetDeleted(client: QueryClient, keys: DeletionKeys): void {
  for (const queryKey of keys.removed) client.removeQueries({ queryKey });
  for (const queryKey of keys.reset) void client.resetQueries({ queryKey });
  for (const queryKey of keys.refetched) void client.invalidateQueries({ queryKey });
}
