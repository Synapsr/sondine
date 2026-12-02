import type { EpisodeSummary, PersonSummary } from "@sondine/api";
import { cn } from "@sondine/ui";
import { Button } from "@sondine/ui/components/button";
import { ChevronLeftIcon, ChevronRightIcon, SearchIcon } from "@sondine/ui/icon";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { orpc } from "../../core/orpc";
import { useEffect, useState } from "react";
import { dayOf } from "../../lib/day";
import {
  clock,
  contextLabel,
  dayTitle,
  episodeLength,
  formatDuration,
  voicesLabel,
} from "../../lib/labels";
import { m } from "../../paraglide/messages.js";
import { headingClassName } from "../journal/journal-block";
import { KindTile } from "../today/today-rows";

// A person's page, beside and under their profile (Téo, 2026-12-02: the
// right of the page was empty, the conversations a long card): what the
// conversations say of them at a glance, and the conversations themselves
// as rows of the People list, a page at a time.

/** Conversations a page of the person's list holds. */
const PAGE = 10;

/** One group of rows, as on People and in Settings. */
const groupClassName = "flex flex-col corner-m bg-cte-canvas p-xxs ring-[1px] ring-neutral-4";

/** At a glance: how many, how long together, since when, last when, and how most often. */
export function PersonFacts({
  summary,
  episodes,
}: {
  summary: PersonSummary;
  episodes: readonly EpisodeSummary[];
}) {
  const today = dayOf(Date.now());
  const named = episodes.filter((episode) =>
    episode.people.some((person) => person.id === summary.person.id),
  );
  if (named.length === 0) return null;
  const nowMs = Date.now();
  const together = named.reduce((sum, episode) => sum + episodeLength(episode, nowMs), 0);
  const first = named.reduce((min, episode) => Math.min(min, episode.startedAtMs), nowMs);
  const kinds = new Map<string, number>();
  for (const episode of named) {
    const kind = contextLabel(episode);
    if (kind !== null) kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
  }
  const often = [...kinds].toSorted((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  type Fact = readonly [label: string, value: string];
  const facts: Fact[] = [
    [m.person_facts_conversations(), String(summary.episodeCount)],
    [m.person_facts_together(), formatDuration(together)],
  ];
  if (summary.lastHeardMs !== null) {
    facts.push([m.person_facts_last(), dayTitle(dayOf(summary.lastHeardMs), today)]);
  }
  facts.push([m.person_facts_first(), dayTitle(dayOf(first), today)]);
  if (often !== null) facts.push([m.person_facts_often(), often]);
  return (
    <section aria-labelledby="person-facts" className="flex flex-col gap-xs">
      <h2 id="person-facts" className={headingClassName}>
        {m.person_facts()}
      </h2>
      <dl className="flex flex-col">
        {facts.map(([label, value]) => (
          <div key={label} className="flex items-baseline justify-between gap-s py-xxs">
            <dt className="text-body-s text-cte-text-muted">{label}</dt>
            <dd className="text-end font-medium tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

const fold = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase().trim();

/**
 * The person's conversations, newest first, a page at a time, as People's
 * rows; the field above finds one fast (Téo, 2026-12-02): what was said, by
 * the transcripts' search, and the rows' own words (first words, names, kind).
 */
export function PersonEpisodes({
  personId,
  episodes,
}: {
  personId: number;
  episodes: readonly EpisodeSummary[];
}) {
  const [page, setPage] = useState(0);
  const [query, setQuery] = useState("");
  const text = query.trim();
  // The transcripts are searched once typing pauses: one search, not one per key.
  const [settled, setSettled] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(text), 350);
    return () => window.clearTimeout(timer);
  }, [text]);
  const said = useQuery(
    orpc.search.query.queryOptions({
      // This person's recordings only, before paging: the oldest are found too.
      input: { text: settled === "" ? "-" : settled, personId, limit: 50 },
      enabled: settled.length >= 2 && settled === text,
      placeholderData: keepPreviousData,
    }),
  );
  const found = new Set(
    text.length < 2 ? [] : (said.data?.episodes ?? []).map((hit) => hit.episode.id),
  );
  const folded = fold(text);
  const matching =
    text === ""
      ? episodes
      : episodes.filter(
          (episode) =>
            found.has(episode.id) ||
            fold(
              [episode.firstWords, voicesLabel(episode), contextLabel(episode)]
                .filter((part) => part !== null)
                .join(" "),
            ).includes(folded),
        );
  const pages = Math.max(1, Math.ceil(matching.length / PAGE));
  const at = Math.min(page, pages - 1);
  const shown = matching.slice(at * PAGE, at * PAGE + PAGE);
  const today = dayOf(Date.now());
  const nowMs = Date.now();
  return (
    // The search is the card's first row (Téo, 2026-12-02): the field and its list are one.
    <section aria-label={m.people_conversations()} className={groupClassName}>
      <label className="flex items-center gap-s px-s py-xs text-cte-text-muted">
        <SearchIcon aria-hidden className="shrink-0" />
        <input
          type="search"
          aria-label={m.person_search()}
          placeholder={m.person_search()}
          value={query}
          maxLength={200}
          onChange={(event) => {
            setQuery(event.target.value);
            setPage(0);
          }}
          className="min-w-0 flex-1 bg-transparent py-xxs text-cte-text outline-none placeholder:text-cte-text-muted"
        />
      </label>
      <span aria-hidden className="mx-s h-[1px] bg-neutral-4" />
      {matching.length === 0 ? (
        <p className="p-s text-body-s text-cte-text-muted">{m.person_search_none()}</p>
      ) : null}
      <ul className={cn("flex flex-col pt-xxs", shown.length === 0 && "hidden")}>
        {shown.map((episode) => (
          <li key={episode.id}>
            <Link
              to="/episode/$id"
              params={{ id: String(episode.id) }}
              className="flex items-center gap-s corner-s p-s control-hover:bg-neutral-2 focus-ring"
            >
              <KindTile episode={episode} size="s" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-body font-medium">
                  {[
                    dayTitle(dayOf(episode.startedAtMs), today),
                    clock(episode.startedAtMs),
                    voicesLabel(episode),
                  ]
                    .filter((part) => part !== null)
                    .join(" · ")}
                </span>
                {episode.firstWords === null ? null : (
                  <span className="truncate text-body-s text-cte-text-muted">
                    {episode.firstWords}
                  </span>
                )}
              </span>
              <span className="shrink-0 text-body-s tabular-nums text-cte-text-muted">
                {formatDuration(episodeLength(episode, nowMs))}
              </span>
              <ChevronRightIcon aria-hidden className="shrink-0 text-cte-text-muted" />
            </Link>
          </li>
        ))}
      </ul>
      {pages === 1 ? null : (
        <nav
          aria-label={m.person_pages()}
          className="flex items-center justify-end gap-xxs px-xxs pt-xxs"
        >
          <span className="me-xs text-body-s tabular-nums text-cte-text-muted">
            {m.person_page_range({
              from: String(at * PAGE + 1),
              to: String(at * PAGE + shown.length),
              total: String(matching.length),
            })}
          </span>
          <Button
            variant="ghost"
            size="icon"
            aria-label={m.person_page_newer()}
            disabled={at === 0}
            onClick={() => setPage(at - 1)}
          >
            <ChevronLeftIcon />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={m.person_page_older()}
            disabled={at === pages - 1}
            onClick={() => setPage(at + 1)}
          >
            <ChevronRightIcon />
          </Button>
        </nav>
      )}
    </section>
  );
}
