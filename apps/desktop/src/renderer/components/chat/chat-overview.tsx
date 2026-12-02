import type { ChatDiscussionSummary } from "@sondine/api";
import { cn } from "@sondine/ui";
import { Button } from "@sondine/ui/components/button";
import { LoaderIcon, LockIcon, TrashIcon } from "@sondine/ui/icon";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { orpc } from "../../core/orpc";
import { dayOf } from "../../lib/day";
import { clock, dayTitle, longDate } from "../../lib/labels";
import { m } from "../../paraglide/messages.js";
import { useAgentPanel } from "./agent-panel-state";
import { overviewGroups } from "./overview-groups";

// Every discussion at once (Téo, 2026-12-01: the « ⋯ » menu only listed
// titles): under the day each was last written in, its first message, then
// where it started (with a lock when limited to it), when, and the model.
// A click opens it; one still answering says so. Under the pointer, a trash
// at its end deletes it, after a second click (Téo, 2026-12-01).

/** Where a discussion started, as a line of the overview names it. */
function focusLabel(discussion: ChatDiscussionSummary, today: string): string {
  const focus = discussion.focus;
  if (focus === null) return m.agent_focus_all();
  switch (focus.kind) {
    case "episode":
      return m.chat_overview_focus_episode();
    case "day":
      return focus.day === today ? m.agent_focus_today() : longDate(focus.day, today);
    case "person":
      return m.chat_overview_focus_person();
  }
}

export function ChatOverview({
  discussions,
  current,
  erased,
  modelName,
}: {
  discussions: readonly ChatDiscussionSummary[];
  current: number | null;
  erased: number;
  modelName: (model: string) => string;
}) {
  const agent = useAgentPanel();
  const today = dayOf(Date.now());
  const groups = overviewGroups(discussions);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-m overflow-y-auto">
      {groups.length === 0 ? (
        <p className="px-s text-body-s text-cte-text-muted">{m.chat_overview_empty()}</p>
      ) : (
        groups.map((group) => (
          <section key={group.day} className="flex flex-col gap-xxs">
            <h3 className="px-s font-medium text-body-xs text-cte-text-muted">
              {dayTitle(group.day, today)}
            </h3>
            <ul className="flex flex-col gap-xxs">
              {group.discussions.map((discussion) => (
                <li key={discussion.id} className="group/row relative">
                  <button
                    type="button"
                    aria-current={discussion.id === current ? "true" : undefined}
                    onClick={() => agent.show(discussion.id, discussion.focus)}
                    className={cn(
                      "flex w-full flex-col items-start gap-xxs corner-s py-xs ps-s pe-[calc(var(--space-xxl)+var(--space-xxs))] text-start",
                      "transition-colors duration-motion ease-motion motion-reduce:transition-none",
                      "focus-ring control-hover:bg-neutral-3",
                      discussion.id === current && "bg-neutral-3",
                    )}
                  >
                    <span className="flex w-full min-w-0 items-center gap-xxs">
                      <span className="min-w-0 flex-1 truncate font-medium text-body-s">
                        {discussion.title}
                      </span>
                      {discussion.running ? (
                        <LoaderIcon
                          title={m.chat_overview_running()}
                          className="shrink-0 animate-spin text-cte-text-muted motion-reduce:animate-none"
                        />
                      ) : null}
                    </span>
                    <span className="flex w-full min-w-0 items-center gap-xxs text-body-xs text-cte-text-muted">
                      {discussion.limited ? (
                        <LockIcon title={m.chat_overview_limited()} className="shrink-0" />
                      ) : null}
                      <span className="min-w-0 truncate">
                        {[
                          focusLabel(discussion, today),
                          clock(discussion.updatedAtMs),
                          modelName(discussion.model),
                        ].join(" · ")}
                      </span>
                    </span>
                  </button>
                  <RowActions discussionId={discussion.id} />
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
      {erased === 0 ? null : (
        <p className="px-s text-body-xs text-cte-text-muted">{m.chat_erased({ count: erased })}</p>
      )}
    </div>
  );
}

/**
 * A discussion's delete, from the list (Téo, 2026-12-01): a trash under the
 * pointer; a first click turns it into « Confirmer », a second deletes. It
 * goes back to the trash after a few seconds, or when the pointer leaves.
 */
function RowActions({ discussionId }: { discussionId: number }) {
  const agent = useAgentPanel();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    if (!confirming) return;
    const timer = window.setTimeout(() => setConfirming(false), 3_000);
    return () => window.clearTimeout(timer);
  }, [confirming]);
  const remove = useMutation(
    orpc.chat.remove.mutationOptions({
      onSuccess: () => {
        // The open discussion, if it was this one, goes with it.
        void queryClient.invalidateQueries({ queryKey: orpc.chat.watch.key() });
        if (agent.discussionId === discussionId) agent.showOverview();
      },
    }),
  );
  return (
    <span
      className="absolute end-xxs top-1/2 -translate-y-1/2"
      onPointerLeave={() => setConfirming(false)}
    >
      {/* One button that turns red and says « Confirmer », same height and corner (Téo, 2026-12-01). */}
      <Button
        variant={confirming ? "danger" : "ghost"}
        size={confirming ? "default" : "icon"}
        aria-label={confirming ? undefined : m.chat_remove()}
        isPending={remove.isPending}
        onClick={() => (confirming ? remove.mutate({ discussionId }) : setConfirming(true))}
        className={cn(
          "transition-[background-color,color,opacity] duration-motion ease-motion",
          confirming ? "px-s" : "opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100",
        )}
      >
        <TrashIcon />
        {confirming ? m.chat_remove_confirm() : null}
      </Button>
    </span>
  );
}
