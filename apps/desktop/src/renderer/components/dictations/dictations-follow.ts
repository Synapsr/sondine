import type { EpisodeApp } from "@sondine/api";
import type { QueryClient, QueryKey } from "@tanstack/react-query";

// The history follows what changes elsewhere (ADR 056), without a window:
// a dictation kept, transcribed or changed grows `Status.dictations`, and
// every history query reads again, each page already loaded included; a
// deletion empties them at once, so no deleted text stays shown nor
// copyable, then they read again.

/** The count moved since the one last seen: the queries under `history` read again. */
export function followDictationRevision(
  client: QueryClient,
  history: QueryKey,
  previous: string | undefined,
  next: string,
): void {
  if (previous === undefined || previous === next) return;
  void client.invalidateQueries({ queryKey: history });
}

/** Something was deleted: the history shows nothing of what it held, then reads again. */
export function forgetDictations(client: QueryClient, history: QueryKey): void {
  void client.resetQueries({ queryKey: history });
}

/** The filter's value for every app. */
export const ALL_APPS = "all";

/** The filter to keep: all apps once the one chosen dictated nothing kept any more. */
export function keptFilter(apps: readonly EpisodeApp[], app: string): string {
  return app === ALL_APPS || apps.some((entry) => entry.bundleId === app) ? app : ALL_APPS;
}

/**
 * Whether the next page may be asked for now: never while any read runs, a
 * refresh included, which asking would cancel (the dictation it was reading
 * would not show). Once it is done, the watcher asks again.
 */
export function mayFetchNext(result: {
  readonly hasNextPage: boolean;
  readonly isFetching: boolean;
}): boolean {
  return result.hasNextPage && !result.isFetching;
}
