import type { EpisodeSummary, EpisodesDayOutput, MomentHour, TraceKind } from "@sondine/api";

// Today's timeline (ADR 007, architecture §11): conversations as rows and the
// moments of each hour collapsed into one row, newest first, with the media
// and dictations the user shows in the same thread, one line each (Téo,
// 2026-11-19). An episode sorts by its start and an hour by the start of the
// hour, so an episode sits above the hour it started in. Traces, of media
// and dictations too, have one counting line, outside the timeline; it counts
// those of the kinds the thread shows (Téo, 2026-12-02: a notification's
// second among the videos was noise).

export type TimelineItem =
  | { readonly kind: "conversation"; readonly episode: EpisodeSummary }
  | { readonly kind: "short"; readonly episode: EpisodeSummary }
  | { readonly kind: "hour"; readonly hour: MomentHour };

const at = (item: TimelineItem) =>
  item.kind === "hour" ? item.hour.startMs : item.episode.startedAtMs;

/**
 * The timeline, newest first: conversations, hours of moments, and `shorts`
 * (media and dictations shown). While older conversations are still to load
 * (`complete` false), hours and shorts older than the oldest loaded
 * conversation wait with them, so nothing shows out of order.
 */
export function timelineItems(
  conversations: readonly EpisodeSummary[],
  hours: readonly MomentHour[],
  complete: boolean,
  shorts: readonly EpisodeSummary[] = [],
): TimelineItem[] {
  const oldest = conversations.reduce(
    (min, episode) => Math.min(min, episode.startedAtMs),
    Number.POSITIVE_INFINITY,
  );
  const shownHours = complete ? hours : hours.filter((hour) => hour.startMs >= oldest);
  const shownShorts = complete ? shorts : shorts.filter((episode) => episode.startedAtMs >= oldest);
  const rank = { conversation: 0, short: 1, hour: 2 } as const;
  return [
    ...conversations.map((episode): TimelineItem => ({ kind: "conversation", episode })),
    ...shownShorts.map((episode): TimelineItem => ({ kind: "short", episode })),
    ...shownHours.map((hour): TimelineItem => ({ kind: "hour", hour })),
  ].toSorted((a, b) => at(b) - at(a) || rank[a.kind] - rank[b.kind]);
}

/** Conversations of several pages, once each (a page may repeat an episode that moved). */
export function mergePages(pages: readonly (readonly EpisodeSummary[])[]): EpisodeSummary[] {
  const seen = new Set<number>();
  const merged: EpisodeSummary[] = [];
  for (const page of pages) {
    for (const episode of page) {
      if (seen.has(episode.id)) continue;
      seen.add(episode.id);
      merged.push(episode);
    }
  }
  return merged;
}

export type DayPart = "morning" | "afternoon" | "evening";

/** Before noon is the morning, before 18:00 the afternoon, then the evening (local time). */
export function dayPart(ms: number): DayPart {
  const hour = new Date(ms).getHours();
  return hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening";
}

/** The timeline cut into parts of the day, in its order (ADR 037: « Ce matin »…). */
export function timelineParts(
  items: readonly TimelineItem[],
): { readonly part: DayPart; readonly items: readonly TimelineItem[] }[] {
  const parts: { part: DayPart; items: TimelineItem[] }[] = [];
  for (const item of items) {
    const part = dayPart(at(item));
    const last = parts.at(-1);
    if (last?.part === part) last.items.push(item);
    else parts.push({ part, items: [item] });
  }
  return parts;
}

/** What an hour row says under its count: previews, or that none has text yet. */
export type HourSummary =
  | { readonly kind: "previews"; readonly texts: readonly string[]; readonly untranscribed: number }
  | { readonly kind: "untranscribed" };

export function hourSummary(hour: MomentHour): HourSummary {
  if (hour.previews.length === 0) return { kind: "untranscribed" };
  return {
    kind: "previews",
    texts: hour.previews.map((preview) => preview.firstWords),
    untranscribed: hour.untranscribed,
  };
}

/** The kinds the day's filter offers (Téo, 2026-12-02). */
export type DayKind = "conversations" | "calls" | "in_person" | "moments" | "media" | "dictations";

/**
 * A view of the day, kept while the screen is open: the kinds and the tags
 * chosen, several of each; none of a side keeps everything of that side.
 */
export interface DayFilter {
  readonly kinds: readonly DayKind[];
  readonly tags: readonly string[];
}

export const NO_FILTER: DayFilter = { kinds: [], tags: [] };

function isKind(item: TimelineItem, kind: DayKind): boolean {
  if (item.kind === "hour") return kind === "moments";
  const { context } = item.episode;
  switch (kind) {
    case "conversations":
      return item.kind === "conversation";
    case "calls":
      return item.kind === "conversation" && context === "call";
    case "in_person":
      return item.kind === "conversation" && (context === "in_person" || context === "mixed");
    case "media":
      return item.kind === "short" && context === "media";
    case "dictations":
      return item.kind === "short" && context === "dictation";
    case "moments":
      return false;
  }
}

/**
 * The timeline through the day's filter: an item of any kind chosen, with
 * any tag chosen. An hour of moments carries no tag, so tags leave it out.
 */
export function filteredItems(items: readonly TimelineItem[], filter: DayFilter): TimelineItem[] {
  return items.filter(
    (item) =>
      (filter.kinds.length === 0 || filter.kinds.some((kind) => isKind(item, kind))) &&
      (filter.tags.length === 0 ||
        (item.kind !== "hour" && item.episode.tags.some((tag) => filter.tags.includes(tag)))),
  );
}

/** A filter is on: some kind or tag chosen. */
export function isFiltering(filter: DayFilter): boolean {
  return filter.kinds.length > 0 || filter.tags.length > 0;
}

/** The tags the day's episodes carry, in the order first met, once each. */
export function dayTags(episodes: readonly EpisodeSummary[]): string[] {
  return [...new Set(episodes.flatMap((episode) => episode.tags))];
}

/** The traces Today's line counts and lists: their kinds, and how many. */
export interface ShownTraces {
  readonly kinds: readonly TraceKind[];
  readonly count: number;
}

/** What the window shows: the menu's media and dictations, and traces at all (Settings ▸ Général). */
export interface DayShows {
  readonly media: boolean;
  readonly dictations: boolean;
  readonly traces: boolean;
}

/**
 * The traces of the kinds the thread shows: none unless « Afficher les
 * traces » is on (Téo, 2026-12-03); then, with a kind chosen, those of media
 * or dictations when chosen, the others with moments; without, the others
 * always, media and dictations when the menu shows them. A tag leaves them
 * out, as it does an hour of moments.
 */
export function shownTraces(
  day: Pick<EpisodesDayOutput, "traces" | "tracesOf">,
  filter: DayFilter,
  shows: DayShows,
): ShownTraces {
  if (!shows.traces || filter.tags.length > 0) return { kinds: [], count: 0 };
  const chosen = (kind: DayKind) => filter.kinds.includes(kind);
  const kinds: TraceKind[] =
    filter.kinds.length > 0
      ? [
          ...(chosen("media") ? (["media"] as const) : []),
          ...(chosen("dictations") ? (["dictations"] as const) : []),
          ...(chosen("moments") ? (["other"] as const) : []),
        ]
      : [
          ...(shows.media ? (["media"] as const) : []),
          ...(shows.dictations ? (["dictations"] as const) : []),
          "other",
        ];
  const of: Record<TraceKind, number> = {
    media: day.tracesOf.media,
    dictations: day.tracesOf.dictations,
    other: day.traces - day.tracesOf.media - day.tracesOf.dictations,
  };
  return { kinds, count: kinds.reduce((sum, kind) => sum + of[kind], 0) };
}

/**
 * Nothing to show: no row, and no trace either as the menu shows them or as
 * the filter chose them (a filter on media shows their traces, whatever the
 * menu hides).
 */
export function isEmptyDay(
  items: readonly TimelineItem[],
  day: Pick<EpisodesDayOutput, "traces" | "tracesOf">,
  filter: DayFilter,
  shows: DayShows,
): boolean {
  return (
    items.length === 0 &&
    shownTraces(day, NO_FILTER, shows).count === 0 &&
    shownTraces(day, filter, shows).count === 0
  );
}
