import { cn } from "@sondine/ui";
import { Button } from "@sondine/ui/components/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@sondine/ui/components/tooltip";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "@sondine/ui/components/menu";
import { PauseIcon, PlayIcon, XIcon } from "@sondine/ui/icon";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams, useSearch } from "@tanstack/react-router";
import { useMemo, useRef } from "react";
import { orpc } from "../../core/orpc";
import { clock, contextLabel, rateLabel, voiceName } from "../../lib/labels";
import { formatOffset } from "../../lib/time";
import { voiceOfLabel, voicesByLabel } from "../../lib/voices";
import { m } from "../../paraglide/messages.js";
import { useShortcut } from "../../shortcuts/shortcuts-provider";
import { speechLanes, type Timeline } from "./player-time";
import { usePlayer, usePlayerState } from "./player-provider";
import {
  PLAYBACK_RATES,
  type PlaybackRate,
  type PlayerProblem,
  type PlayerSnapshot,
} from "./player-store";
import { SpeechScrubber } from "./speech-scrubber";
import { EpisodeAppIcon } from "../shell/app-icon";
import { VoiceAvatar } from "../episode/voice-badge";

// The player at the foot of the screen, below the screen's scroll so nothing
// passes under it (Téo, 2026-11-20), where and when it is useful
// (player-place-rule.ts): play or pause, the position over where each voice
// speaks, the length, the speed, and, away from the episode's own page, a
// link to it. Space plays or pauses and ←/→ move 5 s from anywhere but a
// text field, while it shows (`PlayerKeys`).

const SEEK_STEP_SECONDS = 5;

const problemText: Record<PlayerProblem, () => string> = {
  nothing: () => m.player_nothing(),
  gone: () => m.error_not_found(),
  failed: () => m.player_failed(),
};

const whole = (snapshot: PlayerSnapshot) => snapshot;

/** The player's keys while it shows: never for a player out of sight. */
export function PlayerKeys({ enabled }: { enabled: boolean }) {
  const player = usePlayer();
  const usable = usePlayerState(
    (snapshot) => snapshot.episodeId !== null && snapshot.status !== "error",
  );
  const active = enabled && usable;
  useShortcut("player.toggle", () => player.toggle(), { enabled: active });
  useShortcut("player.back", () => player.seekBy(-SEEK_STEP_SECONDS), { enabled: active });
  useShortcut("player.forward", () => player.seekBy(SEEK_STEP_SECONDS), { enabled: active });
  return null;
}

export function PlayerBar() {
  const player = usePlayer();
  const live = usePlayerState(whole);
  // Closed, it still shows what it held while it goes down (app-shell.tsx).
  const held = useRef(live);
  if (live.episodeId !== null) held.current = live;
  const snapshot = live.episodeId === null ? held.current : live;
  if (snapshot.episodeId === null) return null;
  return (
    // Apart from the screen by the same gap as the screen from the window's edge.
    <div className="pt-xs">
      <section
        data-slot="player"
        aria-label={m.player_label()}
        // A card like the screen above it: as wide, on the same ground, with its corners
        // (Téo, 2026-12-03); a little room around its buttons, whose corners, the play
        // button's too, stay a touch softer than square (6 px) for the feel.
        className="flex w-full items-center gap-m corner-xs bg-cte-canvas p-xs ring-[1px] ring-neutral-4 ring-inset [&_button]:rounded-[calc(var(--radius-xs)-var(--space-xxs)/2)]"
      >
        {snapshot.status === "error" ? (
          <p role="alert" className="flex-1 text-error">
            {problemText[snapshot.problem ?? "failed"]()}
          </p>
        ) : (
          <LoadedEpisode episodeId={snapshot.episodeId} snapshot={snapshot} />
        )}
        <Button
          variant="ghost"
          size="icon"
          aria-label={m.player_close()}
          onClick={() => player.stop()}
        >
          <XIcon />
        </Button>
      </section>
    </div>
  );
}

function LoadedEpisode({ episodeId, snapshot }: { episodeId: number; snapshot: PlayerSnapshot }) {
  const player = usePlayer();
  const params = useParams({ strict: false });
  const search = useSearch({ strict: false });
  const onEpisodePage = params.id === String(episodeId);
  // The transcript the episode page shows, with its search when it has one.
  const q = onEpisodePage && typeof search.q === "string" ? search.q : undefined;
  const detail = useQuery(
    orpc.episodes.get.queryOptions({ input: { episodeId, ...(q === undefined ? {} : { q }) } }),
  );
  const timeline = snapshot.timeline;
  const episode = detail.data?.episode;
  // Times read from the episode's start, like the transcript's.
  const originMs = episode?.startedAtMs ?? timeline?.startedAtMs ?? 0;
  const atMs = (seconds: number) => (timeline?.startedAtMs ?? originMs) + seconds * 1000 - originMs;

  const lanes = useMemo(() => {
    if (detail.data === undefined || timeline === null) return [];
    // Before a transcript, where someone speaks and on which side.
    if (detail.data.segments.length === 0) {
      return speechLanes(
        timeline.speech.map((span) => ({
          startMs: span.startMs,
          endMs: span.endMs,
          voice: { kind: "track", track: span.track } as const,
        })),
        timeline,
      );
    }
    const voices = voicesByLabel(detail.data.speakers);
    return speechLanes(
      detail.data.segments.map((segment) => ({
        startMs: segment.startMs,
        endMs: segment.endMs,
        voice: voiceOfLabel(voices, segment.speakerLabel),
      })),
      timeline,
    );
  }, [detail.data, timeline]);
  const marks = useMemo(
    () => matchMarks(detail.data?.segments ?? [], timeline),
    [detail.data, timeline],
  );

  const playing = snapshot.status === "playing" || snapshot.status === "loading";
  // Never taller than the play button (Téo, 2026-12-03): many voices share its height
  // in thin lanes, without their names.
  const manyVoices = lanes.length > 2;
  const scrubberHeight = manyVoices
    ? "calc(var(--space-xl) + var(--space-xxs))"
    : "var(--space-xl)";
  const durationSeconds = (timeline?.durationMs ?? 0) / 1000;
  const endText = formatOffset(atMs(durationSeconds));
  return (
    <>
      {/* The keys work everywhere outside a text field; this is where they are told. */}
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              size="icon"
              aria-label={playing ? m.player_pause() : m.player_play()}
              isPending={snapshot.status === "loading" && timeline === null}
              onClick={() => player.toggle()}
            />
          }
        >
          {playing ? <PauseIcon /> : <PlayIcon />}
        </TooltipTrigger>
        <TooltipPopup>{m.player_keys_hint()}</TooltipPopup>
      </Tooltip>
      {onEpisodePage || episode === undefined ? null : (
        <Link
          to="/episode/$id"
          params={{ id: String(episodeId) }}
          className="flex max-w-[12rem] shrink-0 items-center gap-xxs corner-xs font-body font-medium text-body-s focus-ring"
        >
          {/* As tall as the words beside it (Téo, 2026-12-03). */}
          <EpisodeAppIcon episode={episode} className="size-[1.3em]" />
          <span className="truncate">
            {[clock(episode.startedAtMs), contextLabel(episode)].filter(Boolean).join(" · ")}
          </span>
        </Link>
      )}
      {lanes.length > 0 && !manyVoices && lanes.every((lane) => lane.others !== true) ? (
        // Who speaks on each lane: a face and a name, level with its lane (Téo, 2026-12-02).
        <span className="flex shrink-0 flex-col justify-around" style={{ height: scrubberHeight }}>
          {lanes.map((lane, index) => (
            <span
              key={index}
              className={cn(
                "flex max-w-[8rem] items-center gap-xxs",
                lanes.length === 1 ? "text-body-xs" : "text-body-xxs",
              )}
            >
              <VoiceAvatar
                name={voiceName(lane.voice)}
                voice={lane.voice}
                className={lanes.length === 1 ? "size-[1.5rem]" : "size-[1rem]"}
              />
              <span className="truncate text-cte-text-muted">{voiceName(lane.voice)}</span>
            </span>
          ))}
        </span>
      ) : null}
      <SpeechScrubber
        height={scrubberHeight}
        seconds={snapshot.seconds}
        durationSeconds={durationSeconds}
        lanes={lanes}
        marks={marks}
        tinted={manyVoices}
        onSeek={(seconds) => player.seek(seconds)}
        label={m.player_position()}
        valueText={(seconds) =>
          m.player_position_value({ position: formatOffset(atMs(seconds)), length: endText })
        }
      />
      {/* Where it is, then how long it lasts, together after the line (Téo, 2026-12-03). */}
      <span className="flex shrink-0 gap-xxs font-data text-body-s tabular-nums">
        <span>{formatOffset(atMs(snapshot.seconds))}</span>
        <span className="text-cte-text-muted">/ {endText}</span>
      </span>
      {/* The speed in one place, as a video player has it (Téo, 2026-12-02): « 1× », then the list. */}
      <Menu>
        <MenuTrigger
          render={
            <Button
              variant="ghost"
              className="shrink-0 tabular-nums"
              aria-label={m.player_speed_value({ speed: rateLabel(snapshot.rate) })}
            />
          }
        >
          {rateLabel(snapshot.rate)}
        </MenuTrigger>
        <MenuPopup align="end" side="top">
          <MenuGroup>
            <MenuGroupLabel>{m.player_speed()}</MenuGroupLabel>
            <MenuRadioGroup
              value={String(snapshot.rate)}
              onValueChange={(value) => {
                const rate = PLAYBACK_RATES.find((candidate) => String(candidate) === value);
                if (rate !== undefined) player.setRate(rate satisfies PlaybackRate);
              }}
            >
              {PLAYBACK_RATES.map((rate) => (
                <MenuRadioItem key={rate} value={String(rate)}>
                  {rate === 1 ? m.player_speed_normal() : rateLabel(rate)}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuGroup>
        </MenuPopup>
      </Menu>
    </>
  );
}

/** Where the search matches sit on the timeline, as fractions. */
function matchMarks(
  segments: readonly { startMs: number; highlights: readonly unknown[] }[],
  timeline: Timeline | null,
): number[] {
  if (timeline === null || timeline.durationMs <= 0) return [];
  return segments
    .filter((segment) => segment.highlights.length > 0)
    .map((segment) =>
      Math.min(Math.max((segment.startMs - timeline.startedAtMs) / timeline.durationMs, 0), 1),
    );
}
