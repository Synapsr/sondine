import type { PlayerSnapshot } from "./player-store";

// When the player shows (Téo, 2026-12-03: « pas l'avoir tout le temps, mais
// uniquement sur certaines pages quand c'est utile… si un audio est play,
// toujours pouvoir le mettre en pause »), always at the screen's foot, in the
// flow, rising from the bottom edge and pushing the page up:
// - on a page where listening is the point (a conversation, a person and
//   their voice), as soon as something is loaded;
// - anywhere else, while something plays, so it can always be paused;
//   paused there, it stays until the page changes, so a pause can be undone;
// - otherwise not: nothing loaded, or paused and left.
// A conversation's page holds its own audio (player-store.ts, `enterPage`):
// opening it gives it the player, another one playing stops, and leaving it
// stops its audio, as a video's with its page. Audio started from a list
// (Today, a person, a search) follows the lists while it plays.

/** A page where listening is the point: a conversation, a person. */
export function isListeningPage(pathname: string): boolean {
  return /^\/episode\/[^/]+/.test(pathname) || /^\/people\/[^/]+/.test(pathname);
}

/**
 * Whether the player shows on `pathname`: `pausedOn` is the page where it
 * stopped playing, null while it plays or before it played.
 */
export function playerShown(
  pathname: string,
  snapshot: Pick<PlayerSnapshot, "episodeId" | "status">,
  pausedOn: string | null,
): boolean {
  if (snapshot.episodeId === null) return false;
  if (isListeningPage(pathname)) return true;
  if (snapshot.status === "playing" || snapshot.status === "loading") return true;
  return (snapshot.status === "paused" || snapshot.status === "ended") && pausedOn === pathname;
}
