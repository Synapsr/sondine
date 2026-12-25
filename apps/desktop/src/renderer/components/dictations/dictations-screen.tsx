import type { DictationHistoryItem, EpisodeApp } from "@sondine/api";
import { cn } from "@sondine/ui";
import { Button } from "@sondine/ui/components/button";
import { Input } from "@sondine/ui/components/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "@sondine/ui/components/menu";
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
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useDeferredValue, useEffect, useRef, useState } from "react";
import { errorMessage, orpc } from "../../core/orpc";
import { dayOf } from "../../lib/day";
import { clock, dayTitle, formatDuration } from "../../lib/labels";
import { m } from "../../paraglide/messages.js";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogPopup,
  AlertDialogTitle,
} from "@sondine/ui/components/alert-dialog";
import { DeleteDialog, RedoMenu } from "../episode/episode-menu";
import { usePlayer } from "../player/player-provider";
import { PlayButton } from "../player/play-button";
import { dictationActions } from "./dictation-actions";
import { ALL_APPS, keptFilter, mayFetchNext } from "./dictations-follow";
import { InfoTip } from "../settings/settings-rows";
import { AppIcon } from "../shell/app-icon";
import { screenClassName, titleClassName } from "../shell/screen";
import { rowDivider } from "../today/today-rows";

// « Dictées » (`/dictations`, ADR 056): every dictation kept, Sondine's and
// the dictation apps' (Hex…), newest first across days, as Hex shows its
// history: when, where it went, the text, how long; copy it (read again from
// core, so nothing deleted is copied), hear it while its audio is kept, redo it
// with another model, delete it. « Recoller la dernière dictée » stays the
// shortcut's, for the other apps: from here, ⌘V would land in Sondine.
// Sondine's dictations are one row each, even several said close together
// in one episode; one cancelled after speech was heard says « Annulée ».
// Those made during a pause are here too (amended 2026-12-10): the ⓘ says so.
// The next page comes on its own near the bottom, after the last one's
// cursor, so days run on from page to page.

const ALL = ALL_APPS;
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
  const { hasNextPage, isFetching, fetchNextPage } = pages;
  // Watched again once a read is done: the bottom still near, the next page comes then.
  useEffect(() => {
    const target = end.current;
    if (target === null || !mayFetchNext({ hasNextPage, isFetching })) return;
    const watcher = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void fetchNextPage();
      },
      { rootMargin: "0px 0px 600px 0px" },
    );
    watcher.observe(target);
    return () => watcher.disconnect();
  }, [hasNextPage, isFetching, fetchNextPage]);
  const apps = useQuery(orpc.dictation.historyApps.queryOptions()).data?.apps;
  // The app filtered on dictated nothing kept any more: all apps again.
  useEffect(() => {
    if (apps !== undefined) setApp((current) => keptFilter(apps, current));
  }, [apps]);
  const today = dayOf(Date.now());
  const days = groupByDay(items);
  const filtering = search !== "" || app !== ALL;
  return (
    <div className={screenClassName}>
      <header className="flex items-center justify-between gap-s">
        <h1 className={cn(titleClassName, "flex items-center gap-xs")}>
          {m.nav_dictations()}
          <span className="text-body-m">
            <InfoTip info={m.dictations_kept_info()} />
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
          {apps === undefined || (apps.length < 2 && app === ALL) ? null : (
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
                <DictationRow key={`${item.episodeId}:${item.part?.fromMs ?? ""}`} item={item} />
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
  // Made here by « Transcrire », shown until the analysis writes the episode's own.
  const [transcribed, setTranscribed] = useState<string | null>(null);
  const actions = dictationActions(item, transcribed);
  // One dictation of several in its episode: its own text, audio and deletion.
  const part = item.part === null ? {} : { part: { ...item.part } };
  const transcribe = useMutation(
    orpc.dictation.redo.mutationOptions({
      // Copied as core gives it: its audio was read just now, deleted audio left out.
      onSuccess: (result) => {
        setTranscribed(result.text);
        if (result.text === null) {
          toasts.add({ title: m.episode_dictate_redo_failed() });
          return;
        }
        void navigator.clipboard.writeText(result.text).then(
          () => toasts.add({ title: m.episode_dictate_redone() }),
          (error: unknown) => toasts.add({ title: errorMessage(error) }),
        );
      },
      onError: (error) => toasts.add({ title: errorMessage(error) }),
    }),
  );
  // The text read again from core: one deleted meanwhile is not copied. What
  // was pasted, or with `said`, what was said (« Brut », ADR 064).
  const copy = (said = false) =>
    void queryClient
      .fetchQuery({
        ...orpc.dictation.text.queryOptions({
          input: { episodeId: item.episodeId, ...part, ...(said ? { said } : {}) },
        }),
        staleTime: 0,
      })
      .then((result) => {
        if (result.text === null) throw new Error("no text");
        return navigator.clipboard.writeText(result.text);
      })
      .then(
        () => toasts.add({ title: m.dictations_copied() }),
        (error: unknown) => toasts.add({ title: errorMessage(error) }),
      );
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
        {/* Text, so it can be selected; a click that selects nothing opens it whole. */}
        <p
          role="button"
          tabIndex={0}
          aria-expanded={open}
          onClick={() => {
            if (window.getSelection()?.isCollapsed !== false) setOpen((was) => !was);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            setOpen((was) => !was);
          }}
          className={cn(
            "cursor-default select-text text-start focus-ring corner-xs",
            open ? "whitespace-pre-wrap" : "line-clamp-2",
          )}
        >
          {item.text !== "" ? (
            (item.pasted ?? item.text)
          ) : transcribed !== null ? (
            transcribed
          ) : (
            <span className="text-cte-text-muted">{m.dictations_no_text()}</span>
          )}
        </p>
        <span className="flex items-center gap-xs text-body-s text-cte-text-muted">
          {where === null ? null : <AppIcon app={{ bundleId: where.bundleId }} name={where.name} />}
          <span className="truncate">
            {[where?.name, length, item.cancelled ? m.dictations_cancelled() : null]
              .filter((piece) => piece !== undefined && piece !== null)
              .join(" · ")}
          </span>
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-xxs opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
        {actions.copy ? (
          <Button variant="ghost" onClick={() => copy()}>
            {m.dictations_copy()}
          </Button>
        ) : null}
        {actions.copy && item.pasted !== null && item.text !== "" ? (
          <Button variant="ghost" onClick={() => copy(true)}>
            {m.dictations_copy_said()}
          </Button>
        ) : null}
        {actions.transcribe ? (
          <Button
            variant="ghost"
            disabled={transcribe.isPending}
            onClick={() => transcribe.mutate({ episodeId: item.episodeId, ...part })}
          >
            {m.dictations_transcribe()}
          </Button>
        ) : null}
        {item.audioGone ? null : (
          <PlayButton
            episodeId={item.episodeId}
            label={time}
            variant="ghost"
            part={item.part ?? undefined}
          />
        )}
        <Menu>
          <MenuTrigger
            render={<Button variant="ghost" size="icon" aria-label={m.episode_more()} />}
          >
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            {item.audioGone ? null : (
              <RedoMenu episodeId={item.episodeId} part={item.part ?? undefined} separated />
            )}
            <MenuItem onClick={() => setDeleting(true)}>{m.dictations_delete()}</MenuItem>
          </MenuPopup>
        </Menu>
        {item.part === null ? (
          <DeleteDialog
            episodeId={item.episodeId}
            open={deleting}
            onOpenChange={setDeleting}
            onDeleted={() =>
              void queryClient.invalidateQueries({ queryKey: orpc.dictation.history.key() })
            }
          />
        ) : (
          <DeletePartDialog
            episodeId={item.episodeId}
            part={item.part}
            open={deleting}
            onOpenChange={setDeleting}
          />
        )}
      </div>
    </li>
  );
}

/**
 * « Supprimer… » on one dictation of several in its episode: that span alone,
 * its text and audio, as a passage of a transcript is deleted; the others stay.
 */
function DeletePartDialog({
  episodeId,
  part,
  open,
  onOpenChange,
}: {
  episodeId: number;
  part: { readonly fromMs: number; readonly toMs: number };
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const player = usePlayer();
  const remove = useMutation(
    orpc.episodes.deletePassage.mutationOptions({
      onSuccess: async () => {
        // Its audio may be in the player's buffer: nothing more of it plays.
        if (player.getSnapshot().episodeId === episodeId) void player.revalidate();
        onOpenChange(false);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: orpc.dictation.history.key() }),
          queryClient.invalidateQueries({ queryKey: orpc.episodes.key() }),
          queryClient.invalidateQueries({ queryKey: orpc.search.key() }),
        ]);
      },
    }),
  );
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogPopup>
        <AlertDialogTitle>{m.dictations_delete_one_title()}</AlertDialogTitle>
        <AlertDialogDescription>{m.dictations_delete_one_description()}</AlertDialogDescription>
        {remove.error === null ? null : (
          <p role="alert" className="text-error">
            {errorMessage(remove.error)}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogClose>{m.cancel()}</AlertDialogClose>
          <Button
            variant="danger"
            isPending={remove.isPending}
            onClick={() => remove.mutate({ episodeId, fromMs: part.fromMs, toMs: part.toMs })}
          >
            {m.episode_delete_confirm()}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
