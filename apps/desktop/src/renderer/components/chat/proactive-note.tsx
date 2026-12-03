import type { JournalCommitment, JournalMarkInput } from "@sondine/api";
import { daysWaiting, followUpDraft, organize } from "@sondine/core/organize";
import { cn } from "@sondine/ui";
import { Button } from "@sondine/ui/components/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "@sondine/ui/components/menu";
import { Notice } from "@sondine/ui/components/notice";
import { CheckIcon, ChevronDownIcon, LoaderIcon } from "@sondine/ui/icon";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { errorMessage, orpc } from "../../core/orpc";
import { addDays, dayOf, nextMonday } from "../../lib/day";
import { m } from "../../paraglide/messages.js";
import { getLocale } from "../../paraglide/runtime.js";
import { commitmentText, dueLabel, journalVoiceName } from "../journal/journal-view";
import { useAgentPanel } from "./agent-panel-state";
import { draftKey, prefillDraft } from "./composer-drafts";

// « Votre journée » (ADR 027, amended 2026-12-03): what the agent says first,
// worked out on this Mac with no model. Its cards are the open commitments
// as they are now: due today and late (the user's), and what others owe the
// user for a week. Each card acts on the user's own commitment through
// `journal.mark`, the procedure the journal uses, and only on a click:
// « Fait », « Repousser », or a follow-up to copy. « Demander à Claude »
// puts a question in the box; the user sends it, or not.

/** Cards a list shows; the rest wait on the Commitments screen. */
export const NOTE_CARDS = 5;

function useMark() {
  const queryClient = useQueryClient();
  return useMutation(
    orpc.journal.mark.mutationOptions({
      onSettled: () => queryClient.invalidateQueries({ queryKey: orpc.journal.key() }),
    }),
  );
}

export function ProactiveNote({ chatReady }: { chatReady: boolean }) {
  const agent = useAgentPanel();
  const note = agent.note;
  const now = Date.now();
  const today = dayOf(now);
  // Read again on focus and every minute: a mark from another window, a new journal pass.
  const commitments = useQuery({
    ...orpc.journal.commitments.queryOptions({ input: { status: "open", days: 30 } }),
    refetchOnWindowFocus: true,
    refetchInterval: 60_000,
  });
  // The state comes back through `chat.proactive`'s stream.
  const read = useMutation(orpc.chat.readNote.mutationOptions());
  const unreadDay = note !== null && !note.read ? note.day : null;
  const { mutate: markRead } = read;
  // Opened is read: the dot on « Demander » goes.
  useEffect(() => {
    if (unreadDay !== null) markRead({ day: unreadDay });
  }, [unreadDay, markRead]);

  if (commitments.error !== null) return <Notice>{errorMessage(commitments.error)}</Notice>;
  if (commitments.data === undefined) {
    return <LoaderIcon className="animate-spin motion-reduce:animate-none" />;
  }
  const lists = organize(commitments.data.commitments, today, now);
  const empty = lists.today.length + lists.overdue.length + lists.waiting.length === 0;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-l overflow-y-auto pb-l">
      {empty ? <p className="text-cte-text-muted">{m.proactive_empty()}</p> : null}
      <NoteList title={m.proactive_today()} items={lists.today} kind="today" today={today} />
      <NoteList title={m.proactive_overdue()} items={lists.overdue} kind="overdue" today={today} />
      <NoteList title={m.proactive_waiting()} items={lists.waiting} kind="waiting" today={today} />
      {chatReady && !empty ? (
        <div>
          <Button
            variant="secondary"
            onClick={() => {
              // The box of a new discussion is the screen's: its words go there.
              prefillDraft(draftKey(null, agent.screenFocus), m.proactive_ask_prompt());
              agent.show(null);
            }}
          >
            {m.proactive_ask_claude()}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

type CardKind = "today" | "overdue" | "waiting";

function NoteList({
  title,
  items,
  kind,
  today,
}: {
  title: string;
  items: readonly JournalCommitment[];
  kind: CardKind;
  today: string;
}) {
  if (items.length === 0) return null;
  const more = items.length - NOTE_CARDS;
  return (
    <section className="flex flex-col gap-xs">
      <h3 className="text-body-s text-cte-text-muted">{title}</h3>
      <ul className="flex flex-col gap-xs">
        {items.slice(0, NOTE_CARDS).map((commitment) => (
          <NoteCard
            key={`${commitment.itemId ?? ""}:${commitment.markId ?? ""}`}
            commitment={commitment}
            kind={kind}
            today={today}
          />
        ))}
      </ul>
      {more <= 0 ? null : (
        <Link
          to="/commitments"
          className="self-start corner-xs text-body-s underline underline-offset-4 focus-ring"
        >
          {m.proactive_more({ count: String(more) })}
        </Link>
      )}
    </section>
  );
}

/** One commitment and what can be done with it, each only on a click. */
function NoteCard({
  commitment,
  kind,
  today,
}: {
  commitment: JournalCommitment;
  kind: CardKind;
  today: string;
}) {
  const mark = useMark();
  const [copied, setCopied] = useState(false);
  const target = { itemId: commitment.itemId, markId: commitment.markId };
  const change = (next: JournalMarkInput["change"]) => mark.mutate({ ...target, change: next });
  const who = commitment.who;
  const meta =
    kind === "waiting"
      ? [
          who === null ? null : journalVoiceName(who, commitment.voices),
          m.proactive_waiting_days({
            count: String(daysWaiting(dayOf(commitment.startMs), today)),
          }),
        ]
      : kind === "overdue" && commitment.due !== null
        ? [dueLabel(commitment.due, today).text]
        : [];
  const draft =
    kind === "waiting"
      ? followUpDraft(
          commitment.text,
          commitment.voices,
          who?.ref ?? null,
          getLocale() === "en" ? "en" : "fr",
        )
      : null;
  return (
    <li className="flex flex-col gap-xs corner-s bg-neutral-2 p-s inset-ring-[1px] inset-ring-neutral-4">
      <div className="flex flex-col">
        <p>{commitmentText(commitment)}</p>
        {meta.length === 0 ? null : (
          <p
            className={cn("text-body-s", kind === "overdue" ? "text-error" : "text-cte-text-muted")}
          >
            {meta.filter((part) => part !== null).join(" · ")}
          </p>
        )}
      </div>
      {draft === null ? null : (
        <p className="border-s-[2px] border-neutral-5 ps-s text-body-s text-cte-text-muted">
          {draft}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-xs">
        {kind === "waiting" ? (
          draft === null ? null : (
            <Button
              variant="secondary"
              onClick={() =>
                void navigator.clipboard.writeText(draft).then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                })
              }
            >
              {copied ? m.proactive_copied() : m.proactive_copy()}
            </Button>
          )
        ) : (
          <PostponeMenu today={today} disabled={mark.isPending} onPick={(due) => change({ due })} />
        )}
        <Button
          variant="ghost"
          isPending={mark.isPending}
          onClick={() => change({ status: "done" })}
        >
          <CheckIcon />
          {m.journal_done()}
        </Button>
      </div>
      {mark.error === null ? null : (
        <p role="alert" className="text-body-s text-error">
          {errorMessage(mark.error)}
        </p>
      )}
    </li>
  );
}

function PostponeMenu({
  today,
  disabled,
  onPick,
}: {
  today: string;
  disabled: boolean;
  onPick: (due: string) => void;
}) {
  const choices = [
    { label: m.proactive_postpone_tomorrow(), due: addDays(today, 1) },
    { label: m.proactive_postpone_monday(), due: nextMonday(today) },
    { label: m.proactive_postpone_week(), due: addDays(today, 7) },
  ];
  return (
    <Menu>
      <MenuTrigger render={<Button variant="secondary" disabled={disabled} />}>
        {m.proactive_postpone()}
        <ChevronDownIcon />
      </MenuTrigger>
      <MenuPopup align="start">
        {choices.map((choice) => (
          <MenuItem key={choice.label} onClick={() => onPick(choice.due)}>
            {choice.label}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}
