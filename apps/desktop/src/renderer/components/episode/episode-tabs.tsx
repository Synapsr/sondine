import type { EpisodeDetail } from "@sondine/api";
import { Button } from "@sondine/ui/components/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@sondine/ui/components/tooltip";
import { ClockIcon } from "@sondine/ui/icon";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@sondine/ui/components/tabs";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import { orpc } from "../../core/orpc";
import { dayOf } from "../../lib/day";
import { m } from "../../paraglide/messages.js";
import { CommitmentRow, ConversationLines } from "../journal/journal-block";
import { journalBusy } from "../journal/journal-view";
import { contextItemDomId } from "./context-strip";
import { focusWhenMounted, SHOW_CONTEXT } from "./context-focus";

// A conversation's three faces (Téo, 2026-12-02): what was said, what the
// journal made of it, and what the user added to it. The transcript stays
// mounted behind the other tabs, so its place, its search and its player
// follow survive a look at the summary. ⌘1, ⌘2 and ⌘3 switch; the last tab
// chosen is the next conversation's, unless a link points into the text.

export type EpisodeTab = "transcript" | "summary" | "context";

/** How often a summary on its way is asked for again. */
const JOURNAL_BUSY_MS = 4_000;

const TABS: readonly EpisodeTab[] = ["transcript", "summary", "context"];
const KEY = "sondine.episode-tab";

function savedTab(): EpisodeTab {
  try {
    const saved = window.localStorage.getItem(KEY);
    return TABS.find((tab) => tab === saved) ?? "transcript";
  } catch {
    return "transcript";
  }
}

/** The tab shown, kept for the next conversation; `toText` forces the transcript (a search hit). */
export function useEpisodeTab(toText: boolean) {
  const [tab, setTab] = useState<EpisodeTab>(() => (toText ? "transcript" : savedTab()));
  const choose = (next: EpisodeTab) => {
    setTab(next);
    try {
      window.localStorage.setItem(KEY, next);
    } catch {
      // A private window keeps the choice for this page only.
    }
  };
  // A pin in the transcript: its item, in the Context tab.
  useEffect(() => {
    const onShow = (event: Event) => {
      if (!(event instanceof CustomEvent) || typeof event.detail !== "number") return;
      choose("context");
      focusWhenMounted(contextItemDomId(event.detail));
    };
    window.addEventListener(SHOW_CONTEXT, onShow);
    return () => window.removeEventListener(SHOW_CONTEXT, onShow);
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return;
      const next = TABS[Number(event.key) - 1];
      if (next === undefined) return;
      event.preventDefault();
      choose(next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return [tab, choose] as const;
}

export function EpisodeTabs({
  tab,
  onTab,
  aside,
  live,
  provisional,
  contextCount,
  transcript,
  summary,
  context,
}: {
  tab: EpisodeTab;
  onTab: (tab: EpisodeTab) => void;
  /** On the tabs' row, at its end: who spoke, the tags, the state. */
  aside: ReactNode;
  /** The conversation goes on: the transcript's tab breathes. */
  live: boolean;
  /** Near-live text waiting for its final pass: why, under the tab's clock. */
  provisional: string | null;
  contextCount: number;
  transcript: ReactNode;
  summary: ReactNode;
  context: ReactNode;
}) {
  return (
    <Tabs value={tab} onValueChange={(value: EpisodeTab) => onTab(value)} className="gap-l">
      <div className="flex flex-wrap items-center justify-between gap-x-m gap-y-s">
        <TabsList aria-label={m.episode_tabs()}>
          <TabsTab value="transcript">
            {m.episode_tab_transcript()}
            {live ? (
              <span className="flex items-center">
                <span aria-hidden className="live-dot size-xs corner-full bg-success" />
                <span className="sr-only">{m.live_on()}</span>
              </span>
            ) : provisional === null ? null : (
              <Tooltip>
                <TooltipTrigger render={<span className="flex items-center text-cte-text-muted" />}>
                  <ClockIcon aria-label={provisional} />
                </TooltipTrigger>
                <TooltipPopup side="bottom" className="max-w-[20rem]">
                  {provisional}
                </TooltipPopup>
              </Tooltip>
            )}
          </TabsTab>
          <TabsTab value="summary">{m.episode_tab_summary()}</TabsTab>
          <TabsTab value="context">
            {m.context_title()}
            {contextCount === 0 ? null : (
              <span className="font-data text-body-xs tabular-nums text-cte-text-muted">
                {contextCount}
              </span>
            )}
          </TabsTab>
        </TabsList>
        {aside}
      </div>
      <TabsPanel
        value="transcript"
        keepMounted
        className="flex flex-col gap-l pt-zero text-body-m text-cte-text"
      >
        {transcript}
      </TabsPanel>
      <TabsPanel value="summary" className="pt-zero text-body-m text-cte-text">
        {summary}
      </TabsPanel>
      <TabsPanel value="context" className="pt-zero text-body-m text-cte-text">
        {context}
      </TabsPanel>
    </Tabs>
  );
}

/**
 * What the journal says of this conversation: its lines, then the
 * commitments made in it. Read from what the journal wrote, never written
 * here; when there is nothing yet, why, and the one thing to do.
 */
export function EpisodeSummary({ detail }: { detail: EpisodeDetail }) {
  const { episode } = detail;
  const day = dayOf(episode.startedAtMs);
  const today = dayOf(Date.now());
  const journal = useQuery(
    orpc.journal.day.queryOptions({
      input: { day },
      // A summary asked for comes once written: ask again while the journal works.
      refetchInterval: (query) => {
        const state = query.state.data?.state;
        return state !== undefined && journalBusy(state) ? JOURNAL_BUSY_MS : false;
      },
    }),
  );
  const queryClient = useQueryClient();
  const write = useMutation(
    orpc.journal.request.mutationOptions({
      onSettled: () => queryClient.invalidateQueries({ queryKey: orpc.journal.key() }),
    }),
  );
  if (journal.data === undefined) return null;
  const { state } = journal.data;
  const conversation = journal.data.conversations.find((item) => item.episodeId === episode.id);
  const commitments = journal.data.commitments.filter(
    (commitment) => commitment.episodeId === episode.id && commitment.status !== "dismissed",
  );
  if (conversation !== undefined || commitments.length > 0) {
    return (
      <div className="flex max-w-[52rem] flex-col gap-l">
        {conversation === undefined ? null : <ConversationLines conversation={conversation} />}
        {commitments.length === 0 ? null : (
          <section aria-labelledby="summary-commitments" className="flex flex-col gap-xs">
            <h2
              id="summary-commitments"
              className="font-body font-medium text-body-s text-cte-text-muted"
            >
              {m.journal_commitments()}
            </h2>
            <ul className="flex flex-col">
              {commitments.map((commitment) => (
                <CommitmentRow
                  key={`${commitment.itemId ?? "m"}-${commitment.markId ?? "i"}`}
                  commitment={commitment}
                  today={today}
                  showDay={false}
                />
              ))}
            </ul>
          </section>
        )}
      </div>
    );
  }
  const off = !state.enabled || !state.installed;
  const text = off
    ? m.summary_off()
    : episode.state === "open"
      ? m.summary_after_end()
      : detail.segments.length === 0 || episode.live
        ? m.summary_after_text()
        : state.writing
          ? m.summary_writing()
          : m.summary_waiting();
  return (
    <EmptyTab>
      <p className="max-w-[24rem] text-cte-text-muted">{text}</p>
      {off ? (
        <Button
          variant="secondary"
          nativeButton={false}
          render={<Link to="/settings/$page" params={{ page: "journal" }} />}
        >
          {m.summary_turn_on()}
        </Button>
      ) : episode.state === "open" || detail.segments.length === 0 || episode.live ? null : (
        <Button
          variant="secondary"
          isPending={write.isPending || state.writing}
          onClick={() => write.mutate({ day })}
        >
          {m.summary_write()}
        </Button>
      )}
    </EmptyTab>
  );
}

/** A tab with nothing in it yet: one quiet place, its line and its action. */
export function EmptyTab({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-s corner-m bg-neutral-2 px-l py-xl text-center">
      {children}
    </div>
  );
}
