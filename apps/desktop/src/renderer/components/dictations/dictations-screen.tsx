import type { DictationHistoryItem, EpisodeApp } from "@sondine/api";
import { cn } from "@sondine/ui";
import { Button } from "@sondine/ui/components/button";
import { Input } from "@sondine/ui/components/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "@sondine/ui/components/menu";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "@sondine/ui/components/select";
import { useToastManager } from "@sondine/ui/components/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@sondine/ui/components/tooltip";
import { EllipsisIcon, SettingsIcon } from "@sondine/ui/icon";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useDeferredValue, useEffect, useRef, useState } from "react";
import { errorMessage, orpc } from "../../core/orpc";
import { dayOf } from "../../lib/day";
import { clock, dayTitle, formatDuration } from "../../lib/labels";
import { m } from "../../paraglide/messages.js";
import { DeleteDialog, RedoMenu } from "../episode/episode-menu";
import { PlayButton } from "../player/play-button";
import { InfoTip } from "../settings/settings-rows";
import { AppIcon } from "../shell/app-icon";
import { screenClassName, titleClassName } from "../shell/screen";
import { rowDivider } from "../today/today-rows";

// « Dictées » (`/dictations`, ADR 056): every dictation kept, Sondine's and
// the dictation apps' (Hex…), newest first across days, as Hex shows its
// history: when, where it went, the text, how long; copy it, paste it again,
// hear it while its audio is kept, redo it with another model, delete it.
// A dictation made during a pause was never kept: the ⓘ says so. The next
// page comes on its own near the bottom, after the last one's cursor, so days
// run on from page to page.

const ALL = "all";
const PAGE = 40;

export function DictationsScreen() {
  const [query, setQuery] = useState("");
  const [app, setApp] = useState(ALL);
  const search = useDeferredValue(query.trim());
  const input = {
    limit: PAGE,
    ...(search === "" ? {} : { query: search }),
    ...(app === ALL ? {} : { app }),
  };
  const pages = useInfiniteQuery(
    orpc.dictation.history.infiniteOptions({
      input: (cursor: string | undefined) => ({
        ...input,
        ...(cursor === undefined ? {} : { cursor }),
      }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
    }),
  );
  const items = pages.data?.pages.flatMap((page) => page.items) ?? [];
  // The next page, once the bottom comes near.
  const end = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = pages;
  useEffect(() => {
    const target = end.current;
    if (target === null || !hasNextPage) return;
    const watcher = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting) && !isFetchingNextPage) {
          void fetchNextPage();
        }
      },
      { rootMargin: "0px 0px 600px 0px" },
    );
    watcher.observe(target);
    return () => watcher.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);
  const apps = pages.data?.pages[0]?.apps ?? [];
  const today = dayOf(Date.now());
  const days = groupByDay(items);
  const filtering = search !== "" || app !== ALL;
  return (
    <div className={screenClassName}>
      <header className="flex items-center justify-between gap-s">
        <h1 className={cn(titleClassName, "flex items-center gap-xs")}>
          {m.nav_dictations()}
          <span className="text-body-m">
            <InfoTip info={m.dictations_pause_info()} />
          </span>
        </h1>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon"
                aria-label={m.dictations_settings()}
                nativeButton={false}
                render={<Link to="/settings/$page" params={{ page: "dictation" }} />}
              />
            }
          >
            <SettingsIcon />
          </TooltipTrigger>
          <TooltipPopup>{m.dictations_settings()}</TooltipPopup>
        </Tooltip>
      </header>
      {items.length === 0 && !filtering ? null : (
        <div className="flex flex-wrap items-center gap-s">
          <Input
            type="search"
            aria-label={m.dictations_search()}
            placeholder={m.dictations_search()}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="min-w-[12rem] flex-1"
          />
          {apps.length < 2 ? null : (
            <div className="w-[12rem] shrink-0">
              <AppFilter apps={apps} value={app} onChange={setApp} />
            </div>
          )}
        </div>
      )}
      {pages.error === null ? null : (
        <p role="alert" className="text-error">
          {errorMessage(pages.error)}
        </p>
      )}
      {pages.data === undefined ? null : items.length === 0 ? (
        <p className="text-cte-text-muted">
          {filtering ? m.dictations_none_found() : m.dictations_empty()}
        </p>
      ) : (
        days.map(([day, list]) => (
          <section key={day} aria-label={dayTitle(day, today)} className="flex flex-col gap-xs">
            <h2 className="font-body font-medium text-body-s text-cte-text-muted">
              {dayTitle(day, today)}
            </h2>
            <ul className="flex flex-col corner-m bg-cte-canvas px-s ring-[1px] ring-neutral-4">
              {list.map((item) => (
                <DictationRow key={item.episodeId} item={item} />
              ))}
            </ul>
          </section>
        ))
      )}
      {hasNextPage ? <div ref={end} aria-hidden className="h-px" /> : null}
    </div>
  );
}

/** The dictations by local day, in the order they came (newest first). */
function groupByDay(items: readonly DictationHistoryItem[]): [string, DictationHistoryItem[]][] {
  const days = new Map<string, DictationHistoryItem[]>();
  for (const item of items) {
    const day = dayOf(item.startedAtMs);
    days.set(day, [...(days.get(day) ?? []), item]);
  }
  return [...days];
}

function AppFilter({
  apps,
  value,
  onChange,
}: {
  apps: readonly EpisodeApp[];
  value: string;
  onChange: (app: string) => void;
}) {
  const items = [
    { value: ALL, label: m.dictations_all_apps() },
    ...apps.map((entry) => ({ value: entry.bundleId, label: entry.name })),
  ];
  return (
    <Select
      items={items}
      value={value}
      onValueChange={(next) => {
        if (typeof next === "string") onChange(next);
      }}
    >
      <SelectTrigger aria-label={m.dictations_app()}>
        <SelectValue />
      </SelectTrigger>
      <SelectPopup>
        {items.map((entry) => (
          <SelectItem key={entry.value} value={entry.value}>
            {entry.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function DictationRow({ item }: { item: DictationHistoryItem }) {
  const toasts = useToastManager();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const paste = useMutation(
    orpc.dictation.paste.mutationOptions({
      onError: (error) => toasts.add({ title: errorMessage(error), type: "error" }),
    }),
  );
  const copy = () =>
    void navigator.clipboard
      .writeText(item.text)
      .then(() => toasts.add({ title: m.dictations_copied() }));
  const where = item.saidTo ?? item.dictatedBy;
  const time = clock(item.startedAtMs);
  const length =
    item.endedAtMs === null ? null : formatDuration(Math.max(0, item.endedAtMs - item.startedAtMs));
  return (
    <li className={`group flex items-start gap-s py-s ${rowDivider}`}>
      <span className="w-[4.5rem] shrink-0 whitespace-nowrap pt-xxs font-data text-body-s text-cte-text-muted tabular-nums">
        {time}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-xxs">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((was) => !was)}
          className={cn(
            "text-start focus-ring corner-xs",
            open ? "whitespace-pre-wrap" : "line-clamp-2",
          )}
        >
          {item.text === "" ? (
            <span className="text-cte-text-muted">{m.dictations_no_text()}</span>
          ) : (
            item.text
          )}
        </button>
        <span className="flex items-center gap-xs text-body-s text-cte-text-muted">
          {where === null ? null : <AppIcon app={{ bundleId: where.bundleId }} name={where.name} />}
          <span className="truncate">
            {[where?.name, length]
              .filter((part) => part !== undefined && part !== null)
              .join(" · ")}
          </span>
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-xxs opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
        <Button variant="ghost" disabled={item.text === ""} onClick={copy}>
          {m.dictations_copy()}
        </Button>
        {item.audioGone ? null : (
          <PlayButton episodeId={item.episodeId} label={time} variant="ghost" />
        )}
        <Menu>
          <MenuTrigger
            render={<Button variant="ghost" size="icon" aria-label={m.episode_more()} />}
          >
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem
              disabled={item.text === "" || paste.isPending}
              onClick={() => paste.mutate({ episodeId: item.episodeId })}
            >
              {m.dictations_paste()}
            </MenuItem>
            {item.audioGone ? null : <RedoMenu episodeId={item.episodeId} />}
            <MenuSeparator />
            <MenuItem onClick={() => setDeleting(true)}>{m.dictations_delete()}</MenuItem>
          </MenuPopup>
        </Menu>
        <DeleteDialog
          episodeId={item.episodeId}
          open={deleting}
          onOpenChange={setDeleting}
          onDeleted={() =>
            void queryClient.invalidateQueries({ queryKey: orpc.dictation.history.key() })
          }
        />
      </div>
    </li>
  );
}
