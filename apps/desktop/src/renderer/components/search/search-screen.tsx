import type {
  EpisodeContext,
  EpisodeSize,
  SearchEpisode,
  SearchHit,
  SearchInput,
} from "@sondine/api";
import { ImportedList } from "../imports/imported-list";
import { cn } from "@sondine/ui";
import { Button } from "@sondine/ui/components/button";
import { Toggle } from "@sondine/ui/components/toggle";
import { Popover, PopoverPopup, PopoverTrigger } from "@sondine/ui/components/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@sondine/ui/components/tooltip";
import { Input } from "@sondine/ui/components/input";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "@sondine/ui/components/menu";
import {
  ChatIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  FilePlusIcon,
  FolderIcon,
  KeyboardIcon,
  MicrophoneIcon,
  PhoneIcon,
  QuoteIcon,
  SearchIcon,
  UsersIcon,
  VideoIcon,
  WaveformIcon,
  XIcon,
} from "@sondine/ui/icon";
import { tagKey } from "@sondine/core/tags";
import { TagManager } from "./tag-manager";
import { SearchMenu } from "./search-menu";
import { keepPreviousData, skipToken, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import { errorMessage, orpc } from "../../core/orpc";
import { dayOf } from "../../lib/day";
import { highlightParts, matchClassName } from "../../lib/highlight";
import { clock, contextLabel, dayTitle, sizeLabel, timeRange, voiceName } from "../../lib/labels";
import { isRecognized, voiceOf } from "../../lib/voices";
import { m } from "../../paraglide/messages.js";
import { filtersOf, type SearchPeriod, type SearchScreenSearch } from "../../routes/search-params";
import { focusSearchField, SEARCH_FIELD_ID } from "./search-field";
import { forgetSearches, recentSearches, rememberSearch } from "./recent-searches";
import { groupByDay, isFiltered, nextOffset, searchInput } from "./search-view";
import { AppIcon } from "../shell/app-icon";
import { KindTile } from "../today/today-rows";
import { FilterColumn, FilterRow } from "../today/day-filter";
import { VoiceAvatar } from "../episode/voice-badge";
import { titleClassName } from "../shell/screen";

// Search (`/search`): the field (⌘K from anywhere), filters by period, size
// and context, and by the app that was in front (ADR 022), then the matches
// grouped by day and episode, newest first.
// Everything is searched by default, media and traces included. A hit opens
// its conversation at that second, playing, with the search highlighted.
// The query and filters live in the URL, so Back returns to the same results.

const route = getRouteApi("/shell/search");

const DEBOUNCE_MS = 250;
const ALL = "all";

const periods: readonly { value: SearchPeriod | typeof ALL; label: () => string }[] = [
  { value: ALL, label: () => m.search_period_all() },
  { value: "today", label: () => m.day_today() },
  { value: "7d", label: () => m.search_period_7d() },
  { value: "30d", label: () => m.search_period_30d() },
];

/** Each size and context with its mark and, under the pointer, what it holds (as Today's filter). */
const sizes: readonly {
  value: EpisodeSize;
  label: () => string;
  what: () => string;
  icon: ReactNode;
}[] = [
  {
    value: "conversation",
    label: () => m.search_size_conversations(),
    what: () => m.filter_conversations_what(),
    icon: <ChatIcon />,
  },
  {
    value: "moment",
    label: () => m.search_size_moments(),
    what: () => m.filter_moments_what(),
    icon: <QuoteIcon />,
  },
  {
    value: "trace",
    label: () => m.search_size_traces(),
    what: () => m.episodes_traces_what(),
    icon: <WaveformIcon />,
  },
];

const contexts: readonly {
  value: EpisodeContext;
  label: () => string;
  what: () => string;
  icon: ReactNode;
}[] = [
  {
    value: "call",
    label: () => m.episode_context_call(),
    what: () => m.filter_calls_what(),
    icon: <PhoneIcon />,
  },
  {
    value: "in_person",
    label: () => m.episode_context_in_person(),
    what: () => m.filter_in_person_what(),
    icon: <UsersIcon />,
  },
  {
    value: "media",
    label: () => m.episode_context_media(),
    what: () => m.filter_media_what(),
    icon: <VideoIcon />,
  },
  {
    value: "mixed",
    label: () => m.episode_context_mixed(),
    what: () => m.search_mixed_what(),
    icon: <MicrophoneIcon />,
  },
  {
    value: "dictation",
    label: () => m.episode_context_dictation(),
    what: () => m.filter_dictations_what(),
    icon: <KeyboardIcon />,
  },
  {
    value: "imported",
    label: () => m.episode_context_imported(),
    what: () => m.search_imported_what(),
    icon: <FolderIcon />,
  },
];

export function SearchScreen() {
  const params = route.useSearch();
  const navigate = route.useNavigate();
  const [text, setText] = useState(params.q ?? "");

  // The URL follows the field once typing pauses (and the field follows the URL on Back).
  useEffect(() => setText(params.q ?? ""), [params.q]);
  useEffect(() => {
    const next = text.trim() === "" ? undefined : text;
    if (next === params.q) return;
    const timer = setTimeout(
      () => void navigate({ search: (previous) => ({ ...previous, q: next }), replace: true }),
      DEBOUNCE_MS,
    );
    return () => clearTimeout(timer);
  }, [text, params.q, navigate]);

  // A search kept once its words settle in the URL (recent-searches.ts).
  useEffect(() => {
    if (params.q !== undefined) rememberSearch(params.q);
  }, [params.q]);

  const setFilters = (patch: Partial<SearchScreenSearch>) =>
    void navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true });

  const first = searchInput(params, dayOf(Date.now()), 0);
  const results = useSearchResults(first);
  const total = first === null ? 0 : (results.data?.pages[0]?.total ?? 0);
  const untranscribed = first === null ? 0 : (results.data?.pages[0]?.untranscribed ?? 0);
  return (
    // Today's width, as the other screens now (Téo, 2026-12-02).
    <div className="mx-auto flex w-full max-w-[76rem] flex-col gap-l">
      <div className="flex items-center gap-s">
        <h1 className={cn(titleClassName, "min-w-0 flex-1")}>{m.nav_search()}</h1>
        {first === null || total === 0 ? null : <SearchMenu input={first} />}
      </div>
      <div className="flex flex-col gap-s">
        {/* How many it found, at the field's end before the button that clears it
            (Téo, 2026-11-27); the results' status says it to a screen reader. */}
        <div className="relative">
          <Input
            id={SEARCH_FIELD_ID}
            type="search"
            autoFocus
            aria-label={m.search_label()}
            placeholder={m.search_placeholder()}
            // WebKit's own clear button gives way to ours, after the count;
            // long words stop before both.
            className={cn(
              "[&::-webkit-search-cancel-button]:appearance-none",
              total > 0 ? "pe-[22rem]" : text === "" ? null : "pe-xxl",
            )}
            value={text}
            onValueChange={(value) => setText(value)}
          />
          <div className="absolute inset-y-zero end-xs flex items-center gap-xs">
            {total === 0 ? null : (
              <span aria-hidden className="text-body-s text-cte-text-muted">
                {m.search_total({ count: total })}
              </span>
            )}
            {/* What it cannot see yet, short, in the field (Téo, 2026-12-02); why, under the pointer. */}
            {untranscribed === 0 ? null : (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span
                      tabIndex={0}
                      className="flex items-center gap-xxs corner-xs text-body-s text-cte-text-muted focus-ring"
                    />
                  }
                >
                  <span aria-hidden>·</span>
                  {m.search_untranscribed_short({ count: untranscribed })}
                </TooltipTrigger>
                <TooltipPopup className="max-w-[18rem]">
                  {m.search_untranscribed({ count: untranscribed })}
                </TooltipPopup>
              </Tooltip>
            )}
            {text === "" ? null : (
              <Button
                variant="ghost"
                size="icon-s"
                aria-label={m.search_clear()}
                onClick={() => {
                  setText("");
                  focusSearchField();
                }}
              >
                <XIcon />
              </Button>
            )}
          </div>
        </div>
        <SearchFilters params={params} onChange={setFilters} />
      </div>
      <Results
        params={params}
        first={first}
        results={results}
        onWords={(words) => {
          setText(words);
          focusSearchField();
        }}
        onTag={(tag) => setFilters({ tags: [tag] })}
        onClearFilters={() => setFilters(noFilters)}
      />
    </div>
  );
}

/** A filter chip (ADR 037): a hairline at rest, ink when it narrows. */
const chip = (active: boolean) =>
  // The app's corners, not a pill's (Téo, 2026-12-02).
  cn("corner-s px-s py-xxs ring-[1px]", active ? "bg-neutral-3 ring-neutral-6" : "ring-neutral-4");

const noFilters = {
  period: undefined,
  sizes: undefined,
  contexts: undefined,
  app: undefined,
  tags: undefined,
};

/**
 * One row: the period, then size and context in one menu, the app that was in
 * front, and a reset once one narrows.
 */
function SearchFilters({
  params,
  onChange,
}: {
  params: SearchScreenSearch;
  onChange: (patch: Partial<SearchScreenSearch>) => void;
}) {
  const period = params.period ?? ALL;
  const chosenSizes = params.sizes ?? [];
  const chosenContexts = params.contexts ?? [];
  const narrowed = chosenSizes.length + chosenContexts.length;
  const toggle = <T,>(list: readonly T[], value: T, on: boolean): T[] | undefined => {
    const next = on ? [...list, value] : list.filter((item) => item !== value);
    return next.length === 0 ? undefined : next;
  };
  const imported = chosenContexts.includes("imported");
  return (
    <div className="flex flex-wrap items-center gap-xs">
      <Menu>
        <MenuTrigger variant="ghost" className={chip(period !== ALL)}>
          {period === ALL
            ? m.search_period_any()
            : periods.find((option) => option.value === period)?.label()}
          <ChevronDownIcon />
        </MenuTrigger>
        <MenuPopup align="start">
          <MenuRadioGroup
            value={period}
            onValueChange={(value) => {
              const chosen = periods.find((option) => option.value === value)?.value;
              onChange({ period: chosen === undefined || chosen === ALL ? undefined : chosen });
            }}
          >
            {periods.map((option) => (
              <MenuRadioItem key={option.value} value={option.value}>
                {option.label()}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuPopup>
      </Menu>
      {/* As Today's filter (Téo, 2026-12-02): two columns, several of each, each kind explained. */}
      <Popover>
        <PopoverTrigger render={<Button variant="ghost" className={chip(narrowed > 0)} />}>
          {narrowed === 0 ? m.search_filters() : m.search_filters_count({ count: narrowed })}
          <ChevronDownIcon />
        </PopoverTrigger>
        <PopoverPopup align="start" className="w-[28rem] gap-xs p-xs">
          <div className="grid grid-cols-2 gap-xs">
            <FilterColumn title={m.search_size()}>
              {sizes.map((option) => (
                <FilterRow
                  key={option.value}
                  icon={option.icon}
                  what={option.what()}
                  checked={chosenSizes.includes(option.value)}
                  onChange={(on) => onChange({ sizes: toggle(chosenSizes, option.value, on) })}
                >
                  {option.label()}
                </FilterRow>
              ))}
            </FilterColumn>
            <FilterColumn title={m.search_context()}>
              {contexts.map((option) => (
                <FilterRow
                  key={option.value}
                  icon={option.icon}
                  what={option.what()}
                  checked={chosenContexts.includes(option.value)}
                  onChange={(on) =>
                    onChange({ contexts: toggle(chosenContexts, option.value, on) })
                  }
                >
                  {option.label()}
                </FilterRow>
              ))}
            </FilterColumn>
          </div>
        </PopoverPopup>
      </Popover>
      <TagFilter tags={params.tags} onChange={(tags) => onChange({ tags })} />
      <AppFilter app={params.app} onChange={(app) => onChange({ app })} />
      {/* What « Importé » keeps, under the pointer (Téo, 2026-12-02: it was unclear). */}
      <Tooltip>
        <TooltipTrigger
          render={
            <Toggle
              pressed={imported}
              onPressedChange={(on) =>
                onChange({ contexts: toggle(chosenContexts, "imported", on) })
              }
              className={chip(imported)}
            />
          }
        >
          <FolderIcon />
          {m.episode_context_imported()}
        </TooltipTrigger>
        <TooltipPopup className="max-w-[18rem]">{m.search_imported_what()}</TooltipPopup>
      </Tooltip>
      {isFiltered(params) ? (
        <Button variant="ghost" onClick={() => onChange(noFilters)}>
          {m.search_reset()}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * The tags (ADR 039), several at once (Téo, 2026-12-02), the latest used
 * first, each with its count, and « Gérer les tags… » last; hidden until a
 * tag exists. A recording with any of them is kept.
 */
function TagFilter({
  tags: chosen,
  onChange,
}: {
  tags: readonly string[] | undefined;
  onChange: (tags: string[] | undefined) => void;
}) {
  const [managing, setManaging] = useState(false);
  const tags = useQuery(orpc.tags.list.queryOptions()).data?.tags ?? [];
  const picked = chosen ?? [];
  if (tags.length === 0 && picked.length === 0) return null;
  // The URL may spell one another way (« idees »): the tag's own name shows.
  const nameOf = (tag: string) =>
    tags.find((option) => tagKey(option.name) === tagKey(tag))?.name ?? tag;
  const has = (name: string) => picked.some((tag) => tagKey(tag) === tagKey(name));
  const set = (next: readonly string[]) => onChange(next.length === 0 ? undefined : [...next]);
  const [first] = picked;
  return (
    <>
      <Popover>
        <PopoverTrigger render={<Button variant="ghost" className={chip(picked.length > 0)} />}>
          {first === undefined
            ? m.search_tag_any()
            : picked.length === 1
              ? `# ${nameOf(first)}`
              : m.filter_more({ first: `# ${nameOf(first)}`, count: picked.length - 1 })}
          <ChevronDownIcon />
        </PopoverTrigger>
        <PopoverPopup align="start" className="w-[16rem] gap-xxs p-xs">
          <FilterColumn title={m.search_tag()}>
            {tags.map((option) => (
              <FilterRow
                key={option.id}
                checked={has(option.name)}
                onChange={(on) =>
                  set(
                    on
                      ? [...picked, option.name]
                      : picked.filter((tag) => tagKey(tag) !== tagKey(option.name)),
                  )
                }
              >
                {`# ${option.name}`}
              </FilterRow>
            ))}
          </FilterColumn>
          <Button variant="ghost" className="justify-start" onClick={() => setManaging(true)}>
            {m.tags_manage()}
          </Button>
        </PopoverPopup>
      </Popover>
      <TagManager
        open={managing}
        onOpenChange={setManaging}
        onRenamed={(from, to) =>
          set(picked.map((tag) => (tagKey(tag) === tagKey(from) ? to : tag)))
        }
        onDeleted={(name) => set(picked.filter((tag) => tagKey(tag) !== tagKey(name)))}
      />
    </>
  );
}

/**
 * « Pendant que j’étais dans… »: the apps something was said in, the latest
 * first; hidden until Sondine has noted one.
 */
function AppFilter({
  app,
  onChange,
}: {
  app: string | undefined;
  onChange: (app: string | undefined) => void;
}) {
  const apps = useQuery(orpc.search.foregroundApps.queryOptions()).data?.apps ?? [];
  const chosen = apps.find((option) => option.bundleId === app);
  if (apps.length === 0 && app === undefined) return null;
  return (
    <Menu>
      <MenuTrigger variant="ghost" className={chip(app !== undefined)}>
        {app === undefined ? (
          m.search_app_any()
        ) : (
          <>
            <AppIcon app={{ bundleId: app }} name={chosen?.name ?? app} />
            {m.search_app_in({ app: chosen?.name ?? app })}
          </>
        )}
        <ChevronDownIcon />
      </MenuTrigger>
      <MenuPopup align="start">
        <MenuGroup>
          <MenuGroupLabel>{m.search_app()}</MenuGroupLabel>
          <MenuRadioGroup
            value={app ?? ALL}
            onValueChange={(value) =>
              onChange(apps.find((option) => option.bundleId === value)?.bundleId)
            }
          >
            <MenuRadioItem value={ALL}>{m.search_app_all()}</MenuRadioItem>
            {apps.map((option) => (
              <MenuRadioItem key={option.bundleId} value={option.bundleId} label={option.name}>
                <span className="flex items-center gap-xs">
                  <AppIcon app={{ bundleId: option.bundleId }} name={option.name} />
                  {option.name}
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}

/** The search's pages, loaded as the list scrolls; nothing before a word. */
function useSearchResults(first: SearchInput | null) {
  return useInfiniteQuery(
    orpc.search.query.infiniteOptions({
      input: first === null ? skipToken : (offset: number) => ({ ...first, offset }),
      initialPageParam: 0,
      getNextPageParam: (page, pages) =>
        nextOffset(
          pages.reduce((count, loaded) => count + loaded.episodes.length, 0),
          page.total,
        ),
      placeholderData: keepPreviousData,
    }),
  );
}

/**
 * Before a word (Téo, 2026-12-02): what the search finds, the last searches
 * to run again, and the user's tags to gather a theme's recordings.
 */
function SearchStart({
  onWords,
  onTag,
}: {
  onWords: (words: string) => void;
  onTag: (tag: string) => void;
}) {
  const [recent, setRecent] = useState(recentSearches);
  const tags = useQuery(orpc.tags.list.queryOptions()).data?.tags ?? [];
  return (
    <div className="flex flex-col gap-l">
      <div className="flex flex-col items-center gap-s corner-m bg-neutral-2 px-l py-xl text-center">
        <span
          aria-hidden
          className="flex size-[3rem] items-center justify-center corner-m bg-cte-canvas text-cte-text-muted shadow-s [&_svg]:size-[1.5rem]"
        >
          <SearchIcon />
        </span>
        <p className="font-medium">{m.search_start_title()}</p>
        <p className="max-w-[28rem] text-body-s text-cte-text-muted">{m.search_hint()}</p>
      </div>
      {recent.length === 0 ? null : (
        <section aria-labelledby="search-recent" className="flex flex-col gap-xs">
          <div className="flex items-center justify-between gap-s">
            <h2 id="search-recent" className="font-medium text-body-s text-cte-text-muted">
              {m.search_recent()}
            </h2>
            <Button
              variant="ghost"
              className="-me-s text-cte-text-muted"
              onClick={() => {
                forgetSearches();
                setRecent([]);
              }}
            >
              {m.search_recent_clear()}
            </Button>
          </div>
          <ul className="flex flex-wrap gap-xs">
            {recent.map((words) => (
              <li key={words}>
                <button
                  type="button"
                  onClick={() => onWords(words)}
                  className={cn(
                    chip(false),
                    "flex items-center gap-xs focus-ring control-hover:bg-neutral-2",
                  )}
                >
                  <ClockIcon className="text-cte-text-muted" />
                  {words}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {tags.length === 0 ? null : (
        <section aria-labelledby="search-tags" className="flex flex-col gap-xs">
          <h2 id="search-tags" className="font-medium text-body-s text-cte-text-muted">
            {m.search_by_tag()}
          </h2>
          <ul className="flex flex-wrap gap-xs">
            {tags.map((tag) => (
              <li key={tag.name}>
                <button
                  type="button"
                  onClick={() => onTag(tag.name)}
                  className={cn(chip(false), "focus-ring control-hover:bg-neutral-2")}
                >
                  # {tag.name}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function Results({
  params,
  first,
  results,
  onWords,
  onTag,
  onClearFilters,
}: {
  params: SearchScreenSearch;
  first: SearchInput | null;
  results: ReturnType<typeof useSearchResults>;
  onWords: (words: string) => void;
  onTag: (tag: string) => void;
  onClearFilters: () => void;
}) {
  const today = dayOf(Date.now());
  if (first === null) {
    // Before a word: what the search does; with one letter: that it needs one more.
    const typed = params.q?.trim() ?? "";
    // « Importé » alone: the imported files, to find one or add one.
    if (typed === "" && params.contexts?.includes("imported") === true) return <ImportedList />;
    if (typed !== "") return <p className="text-cte-text-muted">{m.search_more_letters()}</p>;
    return <SearchStart onWords={onWords} onTag={onTag} />;
  }
  if (results.data === undefined) {
    return results.isError ? (
      <p role="alert" className="text-error">
        {errorMessage(results.error)}
      </p>
    ) : null;
  }
  const [firstPage] = results.data.pages;
  const episodes = results.data.pages.flatMap((page) => page.episodes);
  const total = firstPage?.total ?? 0;
  const days = groupByDay(episodes);
  return (
    <section
      aria-label={m.search_results()}
      aria-busy={results.isFetching}
      className="-mt-xs flex flex-col gap-l"
    >
      {total === 0 ? (
        <NoMatch params={params} onClearFilters={onClearFilters} />
      ) : (
        // The count shows at the field's end; a screen reader hears it here.
        <p role="status" className="sr-only">
          {m.search_total({ count: total })}
        </p>
      )}
      {/* What the search cannot see yet, next to what it found. */}
      {days.map((day) => (
        <section key={day.day} aria-labelledby={`day-${day.day}`} className="flex flex-col gap-s">
          <h2 id={`day-${day.day}`} className="font-body font-medium text-body-m">
            {dayTitle(day.day, today)}
          </h2>
          <ul className="flex flex-col gap-s">
            {day.episodes.map((match) => (
              <EpisodeResult
                key={match.episode.id}
                match={match}
                q={first.text}
                filters={filtersOf(params)}
              />
            ))}
          </ul>
        </section>
      ))}
      {results.hasNextPage ? (
        <Button
          variant="secondary"
          className="self-start"
          isPending={results.isFetchingNextPage}
          onClick={() => void results.fetchNextPage()}
        >
          {m.show_more()}
        </Button>
      ) : null}
    </section>
  );
}

/** No match: says so, and offers the search without filters when it finds something. */
function NoMatch({
  params,
  onClearFilters,
}: {
  params: SearchScreenSearch;
  onClearFilters: () => void;
}) {
  const filtered = isFiltered(params);
  const broad = searchInput({ q: params.q }, dayOf(Date.now()), 0);
  const unfiltered = useQuery(
    orpc.search.query.queryOptions({
      input: filtered && broad !== null ? { ...broad, limit: 1 } : skipToken,
    }),
  );
  const found = unfiltered.data?.total ?? 0;
  const byTag = (params.q?.trim() ?? "") === "" && params.tags !== undefined;
  // A real empty state (Téo, 2026-12-02): what was looked for, why it may not
  // be there, and the way to widen the search.
  return (
    <div className="flex flex-col items-center gap-s corner-m bg-neutral-2 px-l py-xl text-center">
      <span
        aria-hidden
        className="flex size-[3rem] items-center justify-center corner-m bg-cte-canvas text-cte-text-muted shadow-s [&_svg]:size-[1.5rem]"
      >
        <SearchIcon />
      </span>
      <p role="status" className="font-medium">
        {byTag
          ? m.search_tag_none({ tag: (params.tags ?? []).join(", ") })
          : m.search_no_match({ q: params.q?.trim() ?? "" })}
      </p>
      <ul className="flex max-w-[28rem] flex-col gap-xxs text-body-s text-cte-text-muted">
        <li>{m.search_no_match_tip_words()}</li>
        <li>{m.search_no_match_tip_heard()}</li>
        {filtered ? <li>{m.search_no_match_tip_filters()}</li> : null}
      </ul>
      {filtered ? (
        <Button variant="secondary" onClick={onClearFilters}>
          {found > 0 ? m.search_without_filters({ count: found }) : m.search_reset()}
        </Button>
      ) : null}
    </div>
  );
}

type Filters = ReturnType<typeof filtersOf>;

function EpisodeResult({
  match,
  q,
  filters,
}: {
  match: SearchEpisode;
  q: string | undefined;
  filters: Filters;
}) {
  const { episode } = match;
  const kind = [
    sizeLabel(episode.size),
    contextLabel(episode),
    ...episode.tags.map((tag) => `# ${tag}`),
  ]
    .filter(Boolean)
    .join(" · ");
  // A card per recording, as People's rows (Téo, 2026-12-02): its head, then what matched.
  return (
    <li className="flex flex-col corner-m bg-cte-canvas p-xxs ring-[1px] ring-neutral-4">
      <Link
        to="/episode/$id"
        params={{ id: String(episode.id) }}
        search={{ q, ...filters }}
        className="flex items-center gap-s corner-s p-xs focus-ring control-hover:bg-neutral-2"
      >
        <KindTile episode={episode} size="s" />
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-xs">
          <span className="font-body font-medium tabular-nums">
            {timeRange(episode.startedAtMs, episode.endedAtMs)}
          </span>
          <span className="truncate text-body-s text-cte-text-muted">{kind}</span>
        </span>
        {match.hitCount > match.hits.length ? (
          <span className="shrink-0 corner-xs bg-neutral-3 px-xs text-body-xs tabular-nums">
            {m.search_hit_count({ count: match.hitCount })}
          </span>
        ) : null}
        <ChevronRightIcon aria-hidden className="shrink-0 text-cte-text-muted" />
      </Link>
      {match.hits.length === 0 && episode.firstWords !== null ? (
        <p className="line-clamp-2 px-xs pb-xs text-cte-text-muted">{episode.firstWords}</p>
      ) : null}
      {match.hits.length === 0 && match.contextHits.length === 0 ? null : (
        <ul className="flex flex-col">
          {match.hits.map((hit) => (
            <HitRow
              key={hit.segmentId}
              hit={hit}
              episodeId={episode.id}
              selfOrdinal={match.selfOrdinal}
              q={q}
              filters={filters}
            />
          ))}
          {match.contextHits.map((hit) => (
            <li key={`context-${hit.itemId}`}>
              <Link
                to="/episode/$id"
                params={{ id: String(episode.id) }}
                search={{ q, ...filters }}
                className="flex items-start gap-s corner-s p-xs focus-ring control-hover:bg-neutral-2"
              >
                <span
                  aria-hidden
                  className="flex size-[1.75rem] shrink-0 items-center justify-center corner-full bg-neutral-3 text-cte-text-muted"
                >
                  <FilePlusIcon />
                </span>
                <span className="flex min-w-0 flex-col">
                  <span className="font-medium text-body-xs">{m.search_context_hit()}</span>
                  <span className="line-clamp-2">
                    <Highlighted text={hit.text} highlights={hit.highlights} />
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** Text with the ranges the search matched marked. */
function Highlighted({ text, highlights }: Pick<SearchHit, "text" | "highlights">) {
  return highlightParts(text, highlights).map((part, index) =>
    part.match ? (
      <mark key={index} className={cn("font-medium", matchClassName)}>
        {part.text}
      </mark>
    ) : (
      <span key={index}>{part.text}</span>
    ),
  );
}

function HitRow({
  hit,
  episodeId,
  selfOrdinal,
  q,
  filters,
}: {
  hit: SearchHit;
  episodeId: number;
  selfOrdinal: number | null;
  q: string | undefined;
  filters: Filters;
}) {
  const voice = voiceOf(hit.speakerOrdinal, hit.self, selfOrdinal, hit.person, hit.recognized);
  // As a transcript's turn: the voice's face, its name and time, then its words.
  return (
    <li>
      <Link
        to="/episode/$id"
        params={{ id: String(episodeId) }}
        search={{ q, t: hit.startMs, ...filters }}
        className="flex items-start gap-s corner-s p-xs focus-ring control-hover:bg-neutral-2"
      >
        <VoiceAvatar
          name={voice.kind === "self" || voice.kind === "person" ? voiceName(voice) : null}
          voice={voice}
        />
        <span className="flex min-w-0 flex-col">
          <span className="flex items-baseline gap-xs">
            <span
              title={isRecognized(voice) ? m.voice_recognized() : undefined}
              className="truncate font-body font-medium text-body-s"
            >
              {voice.kind === "unknown" ? m.voice_unknown() : voiceName(voice)}
            </span>
            <span className="font-data text-body-xs tabular-nums text-cte-text-muted">
              {clock(hit.startMs)}
            </span>
          </span>
          <span>
            <Highlighted text={hit.text} highlights={hit.highlights} />
          </span>
        </span>
      </Link>
    </li>
  );
}
