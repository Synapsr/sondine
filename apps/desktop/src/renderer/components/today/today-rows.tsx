import type { EpisodeSummary, MomentHour, TimelineLane, TraceKind } from "@sondine/api";
import { Badge } from "@sondine/ui/components/badge";
import { Button } from "@sondine/ui/components/button";
import { Progress } from "@sondine/ui/components/progress";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@sondine/ui/components/tooltip";
import {
  ChevronDownIcon,
  QuoteIcon,
  FolderIcon,
  PauseIcon,
  PlayIcon,
  KeyboardIcon,
  PhoneIcon,
  UsersIcon,
  VideoIcon,
  WaveformIcon,
} from "@sondine/ui/icon";
import { cn } from "@sondine/ui";
import { Link } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { errorMessage } from "../../core/orpc";
import {
  analysisBadge,
  clock,
  contextLabel,
  keptLabel,
  episodeLength,
  formatDuration,
  pageLabel,
  peopleThere,
  voicesLabel,
} from "../../lib/labels";
import { Loading } from "../shell/loading-screen";
import { m } from "../../paraglide/messages.js";
import { getLocale } from "../../paraglide/runtime.js";
import { TranscribeButton } from "../episode/transcribe-button";
import { PlayButton } from "../player/play-button";
import { useEpisodePlayState, usePlayer } from "../player/player-provider";
import { useEpisodePages } from "./episode-pages";
import { hourSummary } from "./today-view";
import { AppIcon, AppIcons, PageMark } from "../shell/app-icon";
import { siteMark } from "../../lib/site-mark";

// The rows of Today: a conversation, a media episode or a dictation on one
// line, an hour of moments (collapsed, its moments loaded when opened), the
// line counting traces, and the short rows that list moments and traces.

export const rowDivider = "inset-shadow-[0_-1px_0_0_var(--neutral-4)] last:inset-shadow-none";
/**
 * A row of the day's thread: no line between rows, a quiet fill under the
 * pointer (Téo, 2026-12-02: the day lighter to look through).
 */
const threadRow = cn(
  // One height for every row of the thread (Téo, 2026-12-02): a conversation's two lines.
  "group/row min-h-[calc(2*var(--line-m)+2*var(--space-s))] corner-m",
  "transition-[background-color] duration-motion ease-motion motion-reduce:transition-none",
  "hover:bg-neutral-2 has-[[data-popup-open]]:bg-neutral-2",
);
/**
 * Every row's time in one column at the end, its length under it (Téo,
 * 2026-12-02: times that move from row to row look wrong); the row's
 * actions, always shown, come before it.
 */
function TimeColumn({ time, length }: { time: string; length: string }) {
  return (
    <span className="flex shrink-0 flex-col items-end text-body-xs tabular-nums text-cte-text-muted">
      <span className="font-data text-body-s text-cte-text">{time}</span>
      <span>{length}</span>
    </span>
  );
}
const linkClassName = "corner-s focus-ring";

/** What a row says when it has no words to show; why it waits is under the pointer (ADR 057). */
function noText(episode: EpisodeSummary): string {
  if (episode.state === "open") return m.today_open_text();
  if (episode.analysisState === "failed") return m.episode_analysis_failed();
  if (episode.analysisState === "complete") return m.episode_no_speech();
  return m.episode_no_text();
}

const tileIcon: Record<NonNullable<EpisodeSummary["context"]> | "none", ReactNode> = {
  call: <PhoneIcon />,
  in_person: <UsersIcon />,
  media: <VideoIcon />,
  mixed: <UsersIcon />,
  dictation: <KeyboardIcon />,
  imported: <FolderIcon />,
  none: <WaveformIcon />,
};

const tileSize = {
  m: "size-[2.25rem] corner-m",
  s: "size-[1.75rem] corner-s",
  // In a calendar card: its corner follows the card's, less the card's inset (Téo, 2026-12-02).
  xs: "size-[1rem] rounded-[calc(var(--radius-xs)-5px)] [&_svg]:size-[0.75rem]",
} as const;

/**
 * An episode at a glance: the icon of its app (Discord, Meet, YouTube, the
 * dictation app) when one was heard, else its kind (call, in person…), with a
 * dot while it goes on. `s` for the one-line rows, `xs` in the calendar.
 */
export function KindTile({
  episode,
  size = "m",
}: {
  episode: EpisodeSummary;
  size?: keyof typeof tileSize;
}) {
  const [app] = episode.apps;
  // A page whose site has its own mark (YouTube, Vimeo, Twitch) shows it in place of the browser.
  const marked = siteMark(episode.page) !== null;
  return (
    <span
      aria-hidden
      className={cn(
        "relative flex shrink-0 items-center justify-center text-cte-text-muted",
        tileSize[size],
        !marked && app === undefined && "bg-neutral-3",
      )}
    >
      {marked ? (
        <PageMark page={episode.page} tile className="size-full" />
      ) : app === undefined ? (
        tileIcon[episode.context ?? "none"]
      ) : (
        <AppIcon app={{ bundleId: app.bundleId }} name={app.name} className="size-full" />
      )}
      {episode.state === "open" ? (
        <span className="absolute -top-[2px] -right-[2px] size-xs corner-full bg-success ring-[2px] ring-cte-canvas" />
      ) : null}
    </span>
  );
}

/**
 * The row's tile, which plays it (Téo, 2026-12-02: a play button at the end
 * of every row was one control too many): under the pointer or the focus, a
 * play mark comes over the app's icon; while it plays, a pause stays there.
 */
function TilePlay({
  episode,
  label,
  quiet = false,
}: {
  episode: EpisodeSummary;
  /** What plays, for the accessible name: « Écouter 16:31 ». */
  label: string;
  /** A moment: no tile, a quote in its place; `compact` within its opened hour. */
  quiet?: boolean | "compact";
}) {
  const player = usePlayer();
  const state = useEpisodePlayState(episode.id);
  const playing = state === "playing" || state === "loading";
  // An app's icon or a site's mark is a rounded square inside its box: the mark follows it.
  const square = quiet === false && (siteMark(episode.page) !== null || episode.apps.length > 0);
  return (
    <button
      type="button"
      aria-label={
        playing
          ? m.player_pause_episode({ episode: label })
          : m.player_play_episode({ episode: label })
      }
      onClick={() => player.toggle(episode.id)}
      className="group/tile relative shrink-0 corner-m focus-ring"
    >
      {quiet === false ? (
        <KindTile episode={episode} />
      ) : (
        <QuietTile compact={quiet === "compact"} />
      )}
      <span
        aria-hidden
        className={cn(
          "tile-play absolute flex items-center justify-center",
          square
            ? "inset-[9%] corner-xs"
            : quiet
              ? "inset-[14%] corner-full"
              : "inset-zero corner-full",
          "transition-opacity duration-motion ease-motion motion-reduce:transition-none",
          playing
            ? "opacity-100"
            : "opacity-0 group-hover/row:opacity-100 group-focus-visible/tile:opacity-100",
        )}
      >
        {playing ? <PauseIcon /> : <PlayIcon />}
      </span>
    </button>
  );
}

export function ConversationRow({
  episode,
  summary,
  progress,
  waitReason,
  nowMs,
}: {
  episode: EpisodeSummary;
  /** What the journal says of it (ADR 028), in place of its first words. */
  summary?: string | undefined;
  /** 0 to 1 while it is the episode being transcribed; null before the first update. */
  progress: number | null | undefined;
  /** Why the transcription queue waits, in words; null when it runs. */
  waitReason: string | null;
  nowMs: number;
}) {
  const time = clock(episode.startedAtMs);
  const context = contextLabel(episode);
  const voices = voicesLabel(episode);
  const kept = keptLabel(episode);
  // The people are the title; the kind is the tile, and named in words when nobody is.
  const title = voices ?? context ?? m.episode_size_conversation();
  const detail = [
    ...(voices === null ? [] : context === null ? [] : [context]),
    ...(kept === null ? [] : [kept]),
  ].join(" · ");
  // Waiting is the normal state: only what differs gets a word, in grey after the title
  // (colors and a column of its own broke the rows' rhythm).
  const badge =
    episode.state === "open"
      ? m.episode_state_open()
      : episode.live && episode.analysisState !== "running"
        ? m.today_live_text()
        : // A failure says what it was beside « Transcrire » (RequestState).
          episode.analysisState === "running" || episode.analysisState === "stale"
          ? analysisBadge[episode.analysisState].label()
          : null;
  return (
    <li className={cn("flex items-center gap-s p-s", threadRow)}>
      <TilePlay episode={episode} label={time} />
      <Link
        to="/episode/$id"
        params={{ id: String(episode.id) }}
        aria-label={`${time} · ${title}`}
        className={`flex min-w-0 flex-1 items-center gap-s ${linkClassName}`}
      >
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-xs">
            <span className="truncate font-medium">{title}</span>
            {badge === null ? null : <Badge className="shrink-0">{badge}</Badge>}
            {/* The tile shows the first app; the others follow the title. */}
            <AppIcons apps={episode.apps.slice(1)} />
            {detail === "" ? null : (
              <span className="truncate text-body-xs text-cte-text-muted">{detail}</span>
            )}
          </span>
          {progress === undefined ? (
            <span className="line-clamp-2 text-cte-text-muted">
              {summary ?? episode.firstWords ?? noText(episode)}
            </span>
          ) : (
            <span className="flex items-center gap-s pt-xs">
              <Progress
                aria-label={m.analysis_running()}
                value={progress === null ? null : Math.round(progress * 100)}
                className="max-w-[16rem]"
              />
              {progress === null ? null : (
                <span className="shrink-0 text-body-xs tabular-nums text-cte-text-muted">
                  {percent(progress)}
                </span>
              )}
            </span>
          )}
        </span>
      </Link>
      <TranscribeButton episode={episode} compact why={waitReason} />
      <TimeColumn time={time} length={formatDuration(episodeLength(episode, nowMs))} />
    </li>
  );
}

function percent(share: number): string {
  return new Intl.NumberFormat(getLocale(), { style: "percent" }).format(share);
}

function hourLabel(startMs: number): string {
  return new Intl.DateTimeFormat(getLocale(), { hour: "numeric" }).format(startMs);
}

/** A moment's place in the tiles' column: a quote as large as a tile's mark, no box around it. */
function QuietTile({ compact = false }: { compact?: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex w-[2.25rem] shrink-0 items-center justify-center text-cte-text-muted",
        compact ? "h-[1.75rem] [&_svg]:size-[1.125rem]" : "h-[2.25rem] [&_svg]:size-[1.5rem]",
      )}
    >
      <QuoteIcon />
    </span>
  );
}

/**
 * A moment, a few words caught in passing: below the conversations in
 * weight (Téo, 2026-12-02: a moment matters much less), at the rows' height
 * all the same: its words in quotes, in grey, no title, a quote for a tile.
 * `compact` within its hour, opened: smaller, its time alone.
 */
function MomentRow({
  episode,
  nowMs,
  compact = false,
}: {
  episode: EpisodeSummary;
  nowMs: number;
  compact?: boolean;
}) {
  const time = clock(episode.startedAtMs);
  const words = episode.firstWords;
  return (
    <li
      className={
        compact
          ? "group/row flex items-center gap-s corner-s px-s py-xxs transition-[background-color] duration-motion ease-motion hover:bg-neutral-3 motion-reduce:transition-none"
          : cn("flex items-center gap-s px-s", threadRow)
      }
    >
      <TilePlay episode={episode} label={time} quiet={compact ? "compact" : true} />
      <Link
        to="/episode/$id"
        params={{ id: String(episode.id) }}
        aria-label={`${time} · ${words ?? noText(episode)}`}
        className={cn(
          "min-w-0 flex-1 truncate text-cte-text-muted",
          compact && "text-body-s",
          linkClassName,
        )}
      >
        {words === null ? noText(episode) : m.today_moment_words({ words })}
      </Link>
      {compact ? (
        <span className="shrink-0 font-data text-body-xs tabular-nums text-cte-text-muted">
          {time}
        </span>
      ) : (
        <TimeColumn time={time} length={formatDuration(episodeLength(episode, nowMs))} />
      )}
    </li>
  );
}

/**
 * An hour's moments (Téo, 2026-12-02: « 1 moment » in a box of its own said
 * little and looked heavy). A lone moment is a moment's row. Several are one
 * row, their count and first words, the whole row opening them; opened, the
 * row and its moments are one grey block, the moments small.
 */
export function MomentHourRow({
  day,
  hour,
  revision,
  nowMs,
}: {
  day: string;
  hour: MomentHour;
  revision: string;
  nowMs: number;
}) {
  const [open, setOpen] = useState(false);
  const single = hour.moments === 1;
  const pages = useEpisodePages(
    { day, lane: "moments", hour: hour.hour },
    revision,
    single || open,
  );
  const episodes = pages.data?.pages.flatMap((page) => page.episodes) ?? [];
  const [only] = episodes;
  if (single && only !== undefined) return <MomentRow episode={only} nowMs={nowMs} />;
  const summary = hourSummary(hour);
  const head = (
    <>
      {single ? (
        <QuietTile />
      ) : (
        // Under the pointer, an arrow over the quote: the row opens (Téo, 2026-12-02).
        <span className="relative shrink-0">
          <QuietTile />
          <span
            aria-hidden
            className={cn(
              "tile-play absolute top-1/2 left-1/2 flex size-[1.75rem] -translate-1/2 items-center justify-center corner-full",
              "transition-opacity duration-motion ease-motion motion-reduce:transition-none",
              "opacity-0 group-hover/hour:opacity-100 group-focus-visible/hour:opacity-100",
            )}
          >
            <ChevronDownIcon
              className={cn(
                "transition-[rotate] duration-motion ease-motion motion-reduce:transition-none",
                open && "rotate-180",
              )}
            />
          </span>
        </span>
      )}
      <span className="min-w-0 flex-1 truncate text-start text-cte-text-muted">
        <span className="text-cte-text">{m.today_moments({ count: hour.moments })}</span>{" "}
        {summary.kind === "untranscribed"
          ? m.today_moments_untranscribed()
          : summary.texts.map((words) => m.today_moment_words({ words })).join(" ")}
      </span>
      <span className="shrink-0 font-data text-body-s tabular-nums">{hourLabel(hour.startMs)}</span>
    </>
  );
  // A lone moment while it loads: the same row, still.
  if (single) return <li className={cn("flex items-center gap-s px-s", threadRow)}>{head}</li>;
  return (
    <li
      className={cn(
        "flex flex-col corner-m transition-[background-color] duration-motion ease-motion motion-reduce:transition-none",
        open ? "bg-neutral-2 pb-xs" : "hover:bg-neutral-2",
      )}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="group/hour flex min-h-[calc(2*var(--line-m)+2*var(--space-s))] items-center gap-s corner-m px-s focus-ring"
      >
        {head}
      </button>
      {open ? (
        <ul className="chat-step-in flex flex-col px-xs">
          {episodes.map((episode) => (
            <MomentRow key={episode.id} episode={episode} nowMs={nowMs} compact />
          ))}
          {pages.hasNextPage ? (
            <li>
              <Button
                variant="ghost"
                isPending={pages.isFetchingNextPage}
                onClick={() => void pages.fetchNextPage()}
              >
                {m.show_more()}
              </Button>
            </li>
          ) : null}
        </ul>
      ) : null}
    </li>
  );
}

/**
 * The day's traces, once « Afficher les traces » is on (Téo, 2026-12-03: « une
 * petite section traces, et dedans toutes les traces, le moins important
 * visuellement »): last, under a title like the parts' and quieter, the rows
 * small and muted.
 */
export function TracesPart({
  day,
  count,
  kinds,
  revision,
  nowMs,
}: {
  day: string;
  count: number;
  /** The kinds of trace counted and listed. */
  kinds: readonly TraceKind[];
  revision: string;
  nowMs: number;
}) {
  return (
    <section aria-label={m.episodes_traces({ count })} className="flex flex-col gap-xxs pt-s">
      <h2 className="flex items-baseline gap-xs font-body font-medium text-body-xs text-cte-text-muted">
        <Tooltip>
          <TooltipTrigger render={<span tabIndex={0} className="corner-xs focus-ring" />}>
            {m.episodes_traces_title()}
          </TooltipTrigger>
          <TooltipPopup>{m.episodes_traces_what()}</TooltipPopup>
        </Tooltip>
        <span className="font-data tabular-nums">{count}</span>
      </h2>
      <EpisodeList day={day} lane="traces" kinds={kinds} revision={revision} nowMs={nowMs} quiet />
    </section>
  );
}

/** Short rows for one lane (and hour) of the day, loaded when shown. */
export function EpisodeList({
  day,
  lane,
  hour,
  kinds,
  revision,
  nowMs,
  quiet = false,
}: {
  day: string;
  lane: TimelineLane;
  hour?: number;
  kinds?: readonly TraceKind[];
  revision: string;
  nowMs: number;
  /** The words muted too: the traces, the day's least important part. */
  quiet?: boolean;
}) {
  const pages = useEpisodePages(
    {
      day,
      lane,
      ...(hour === undefined ? {} : { hour }),
      ...(kinds === undefined ? {} : { kinds }),
    },
    revision,
    true,
  );
  if (pages.data === undefined) {
    return pages.isError ? (
      <p role="alert" className="text-error">
        {errorMessage(pages.error)}
      </p>
    ) : (
      <Loading />
    );
  }
  const episodes = pages.data.pages.flatMap((page) => page.episodes);
  return (
    <div className="flex flex-col gap-xs">
      <ul className="flex flex-col">
        {episodes.map((episode) => (
          <ShortRow key={episode.id} episode={episode} nowMs={nowMs} quiet={quiet} />
        ))}
      </ul>
      {pages.hasNextPage ? (
        <Button
          variant="ghost"
          className="self-start"
          isPending={pages.isFetchingNextPage}
          onClick={() => void pages.fetchNextPage()}
        >
          {m.show_more()}
        </Button>
      ) : null}
    </div>
  );
}

/** A moment or a trace: its time, its words, its length, play. */
export function ShortRow({
  episode,
  nowMs,
  quiet = false,
}: {
  episode: EpisodeSummary;
  nowMs: number;
  quiet?: boolean;
}) {
  const time = clock(episode.startedAtMs);
  const kept = keptLabel(episode);
  return (
    <li className={`flex items-center gap-s py-xxs ${rowDivider}`}>
      <Link
        to="/episode/$id"
        params={{ id: String(episode.id) }}
        className={`flex min-w-0 flex-1 items-center gap-s py-xxs ${linkClassName}`}
      >
        <span className="flex w-[4.5rem] shrink-0 flex-col gap-xxs">
          <span className="font-data text-body-xs whitespace-nowrap tabular-nums text-cte-text-muted">
            {time}
          </span>
          <AppIcons apps={episode.apps} />
        </span>
        <span
          className={
            quiet || episode.firstWords === null
              ? "min-w-0 flex-1 truncate text-cte-text-muted"
              : "min-w-0 flex-1 truncate text-cte-text"
          }
        >
          {episode.firstWords ?? noText(episode)}
        </span>
        <span className="shrink-0 text-body-xs tabular-nums text-cte-text-muted">
          {[
            ...(peopleThere(episode).length === 0 ? [] : [voicesLabel(episode)]),
            ...(kept === null ? [] : [kept]),
            formatDuration(episodeLength(episode, nowMs)),
          ].join(" · ")}
        </span>
      </Link>
      <PlayButton episodeId={episode.id} label={time} variant="ghost" />
    </li>
  );
}

/**
 * A media episode or a dictation in the day's thread, on one line: its app,
 * what played it or where it was said, its first words; its time and length
 * where a conversation has them.
 */
export function LaneRow({ episode, nowMs }: { episode: EpisodeSummary; nowMs: number }) {
  const time = clock(episode.startedAtMs);
  const [app] = episode.apps;
  // The page a browser played names it better than the browser does.
  const source =
    episode.page === null
      ? (app?.name ?? contextLabel(episode) ?? m.episode_size_moment())
      : pageLabel(episode.page);
  return (
    <li className={cn("flex items-center gap-s px-s py-xs", threadRow)}>
      {/* Every tile of the thread at one size (Téo, 2026-12-02). */}
      <TilePlay episode={episode} label={time} />
      <Link
        to="/episode/$id"
        params={{ id: String(episode.id) }}
        aria-label={`${time} · ${source}`}
        className={`flex min-w-0 flex-1 items-center gap-s ${linkClassName}`}
      >
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium">{source}</span>{" "}
          <span className="text-cte-text-muted">{episode.firstWords ?? noText(episode)}</span>
        </span>
      </Link>
      <TimeColumn time={time} length={formatDuration(episodeLength(episode, nowMs))} />
    </li>
  );
}
