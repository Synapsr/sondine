import { Button } from "@sondine/ui/components/button";
import { PauseIcon, PlayIcon } from "@sondine/ui/icon";
import { useSyncExternalStore } from "react";
import { m } from "../../paraglide/messages.js";
import { useEpisodePlayState, usePlayer } from "./player-provider";

/** One dictation of several in an episode (a row of Dictées): its wall span. */
export interface PlayPart {
  readonly fromMs: number;
  readonly toMs: number;
}

// Which part of its episode the player was last started on: rows of one
// episode each play their own dictation, and only that row shows « pause ».
let partStarted: string | null = null;
const partListeners = new Set<() => void>();
const partKey = (episodeId: number, part: PlayPart) => `${episodeId}:${part.fromMs}`;
function startPart(key: string | null) {
  partStarted = key;
  for (const listener of partListeners) listener();
}
const subscribePart = (listener: () => void) => {
  partListeners.add(listener);
  return () => void partListeners.delete(listener);
};

/**
 * Plays an episode in the app's player, or pauses it when it is the one
 * playing. With `part`, one dictation of several in the episode: it starts
 * there, and another row of the same episode starts its own. Every play
 * button in the app is this one.
 */
export function PlayButton({
  episodeId,
  label,
  variant = "secondary",
  part,
}: {
  episodeId: number;
  /** What plays, for the accessible name: « Écouter 16:31 ». */
  label: string;
  variant?: "secondary" | "ghost";
  part?: PlayPart | undefined;
}) {
  const player = usePlayer();
  const state = useEpisodePlayState(episodeId);
  const started = useSyncExternalStore(subscribePart, () => partStarted);
  const mine = part === undefined ? null : partKey(episodeId, part);
  const active = state === "playing" || state === "loading";
  const playing = active && (mine === null || started === mine);
  return (
    <Button
      variant={variant}
      size="icon"
      aria-label={
        playing
          ? m.player_pause_episode({ episode: label })
          : m.player_play_episode({ episode: label })
      }
      isPending={playing && state === "loading"}
      onClick={() => {
        if (part === undefined || mine === null) {
          startPart(null);
          player.toggle(episodeId);
        } else if (playing) {
          player.pause();
        } else if (started === mine && player.getSnapshot().episodeId === episodeId) {
          // Its own dictation, paused: it goes on where it was.
          player.toggle(episodeId);
        } else {
          startPart(mine);
          void player.play(episodeId, part.fromMs);
        }
      }}
    >
      {playing ? <PauseIcon /> : <PlayIcon />}
    </Button>
  );
}
