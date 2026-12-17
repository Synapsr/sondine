import { useRouterState } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { usePlayerState } from "./player-provider";
import { playerShown } from "./player-place-rule";
import type { PlayerSnapshot } from "./player-store";

// Whether the player shows on the page shown, by player-place-rule.ts.

/** Paused, then its page left: no page is the one of the pause any more (a path is never empty). */
const LEFT = "";

const loadedState = (snapshot: PlayerSnapshot) =>
  snapshot.episodeId === null ? "none" : snapshot.status;
const episodeOf = (snapshot: PlayerSnapshot) => snapshot.episodeId;

export function usePlayerShown(): boolean {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const status = usePlayerState(loadedState);
  const episodeId = usePlayerState(episodeOf);
  // The page where it stopped playing: the one shown when it did. Leaving it
  // ends the leave to show it there: coming back does not bring it back.
  const [pausedOn, setPausedOn] = useState<string | null>(null);
  useEffect(() => {
    if (status === "playing" || status === "loading" || status === "none") setPausedOn(null);
    else if (status === "paused" || status === "ended")
      setPausedOn((current) =>
        current === null ? pathname : current === pathname ? current : LEFT,
      );
  }, [status, pathname]);
  return playerShown(
    pathname,
    { episodeId, status: status === "none" ? "idle" : status },
    // Paused this very moment: the page shown, already, so the player never dips.
    pausedOn ?? pathname,
  );
}
