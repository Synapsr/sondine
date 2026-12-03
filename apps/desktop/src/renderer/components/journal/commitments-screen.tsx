import type { JournalCommitment } from "@sondine/api";
import { cn } from "@sondine/ui";
import { Button } from "@sondine/ui/components/button";
import { useToastManager } from "@sondine/ui/components/toast";
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@sondine/ui/components/collapsible";
import { CheckIcon, CircleCheckIcon, XIcon } from "@sondine/ui/icon";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { createContext, use, useState } from "react";
import { errorMessage, orpc } from "../../core/orpc";
import { dayOf } from "../../lib/day";
import { m } from "../../paraglide/messages.js";
import { titleClassName } from "../shell/screen";
import { CommitmentRow, headingClassName } from "./journal-block";
import { commitmentBoard, commitmentKeys, commitmentSides, namesAny } from "./journal-view";
import { PeopleFilter } from "./people-filter";

// Commitments (`/commitments`, Téo, 2026-11-19): every commitment the
// journal found in the last 90 days, not only today's (ADR 028). Open ones
// by when they are due: late, the next 7 days, later, without a date; those
// between other people fold under a line. « Faits » lists the done ones, to
// undo one. A menu keeps those naming one person. Each list shows its first
// few and more on demand, so the page never opens on everything (Téo,
// 2026-11-19). Each row is Today's: checking it strikes it, then it leaves;
// its time opens the sentence.

const REFRESH_MS = 15_000;
/** How far back the page looks: the journal's longest window. */
const DAYS = 90;
/** A group shows this many first, then this many more at each click. */
const FIRST = 5;
const MORE = 10;

/** A segment of À faire · Faits, as the calendar's Jour · Semaine · Mois. */
const segmentClassName = cn(
  "corner-xs px-[calc((var(--space-xs)+var(--space-s))/2)] py-[calc((var(--space-xs)+var(--space-s))/2-var(--space-xxs))]",
  "font-body font-medium text-body-s text-cte-text-muted",
  "transition-[background-color,color] duration-motion ease-motion motion-reduce:transition-none",
  "control-hover:text-cte-text focus-ring",
  "aria-pressed:bg-cte-canvas aria-pressed:text-cte-text aria-pressed:shadow-s",
);

export function CommitmentsScreen() {
  const today = dayOf(Date.now());
  const [shown, setShown] = useState<"open" | "done">("open");
  // Opened from Today's « Avec … »: that person's, the filter left to the user.
  const person = useSearch({ from: "/shell/commitments" }).person;
  const [people, setPeople] = useState<string[]>(person === undefined ? [] : [person]);
  const [choosing, setChoosing] = useState(false);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string) =>
    setChosen((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const stopChoosing = () => {
    setChoosing(false);
    setChosen(new Set());
  };
  const state = useQuery(orpc.journal.day.queryOptions({ input: {} }));
  const enabled = state.data?.state.enabled === true;
  const open = useQuery(
    orpc.journal.commitments.queryOptions({
      input: { status: "open", days: DAYS },
      refetchInterval: REFRESH_MS,
      enabled,
    }),
  );
  const done = useQuery(
    orpc.journal.commitments.queryOptions({
      input: { status: "done", days: DAYS },
      refetchInterval: REFRESH_MS,
      enabled,
    }),
  );
  const list = shown === "open" ? open : done;
  const all = list.data?.commitments ?? [];
  const keys = [...new Set(all.flatMap(commitmentKeys))];
  const kept = all.filter((commitment) => namesAny(commitment, people));

  return (
    // Today's width, for the two columns (Téo, 2026-12-02).
    <div className="mx-auto flex w-full max-w-[76rem] flex-col gap-l">
      <header className="flex flex-col gap-xs">
        <h1 className={titleClassName}>{m.nav_commitments()}</h1>
        <p className="text-cte-text-muted">{m.commitments_description()}</p>
      </header>
      {state.data !== undefined && !enabled ? (
        <p className="text-cte-text-muted">
          {m.commitments_off()}{" "}
          <Link
            to="/settings/$page"
            params={{ page: "journal" }}
            className="corner-xs underline underline-offset-4 focus-ring"
          >
            {m.commitments_off_link()}
          </Link>
        </p>
      ) : (
        <>
          {/* À faire · Faits as the app's tabs; whom it names, last and quieter (Téo, 2026-12-02). */}
          <div className="flex flex-wrap items-center gap-xs">
            <div role="group" className="flex items-center corner-s bg-neutral-3 p-xxs">
              {(["open", "done"] as const).map((each) => (
                <button
                  key={each}
                  type="button"
                  aria-pressed={shown === each}
                  onClick={() => setShown(each)}
                  className={cn(segmentClassName, "flex items-center gap-xs")}
                >
                  {each === "open" ? m.commitments_open() : m.commitments_done()}
                  <Count value={(each === "open" ? open : done).data?.commitments.length} />
                </button>
              ))}
            </div>
            {kept.length === 0 ? null : (
              <Button
                variant={choosing ? "secondary" : "ghost"}
                aria-pressed={choosing}
                onClick={() => (choosing ? stopChoosing() : setChoosing(true))}
              >
                {choosing ? <XIcon /> : <CheckIcon />}
                {choosing ? m.commitments_choose_stop() : m.commitments_choose_start()}
              </Button>
            )}
            {keys.length === 0 && people.length === 0 ? null : (
              <PeopleFilter keys={keys} chosen={people} onChange={setPeople} />
            )}
          </div>
          {list.error === null ? null : (
            <p role="alert" className="text-error">
              {errorMessage(list.error)}
            </p>
          )}
          <Choosing value={choosing ? { chosen, toggle } : null}>
            {list.data === undefined ? null : shown === "open" ? (
              <OpenBoard commitments={kept} today={today} />
            ) : kept.length === 0 ? (
              <EmptyCommitments
                title={m.commitments_none_done()}
                line={m.commitments_none_done_line()}
              />
            ) : (
              <PagedList key={people.join("|")} items={kept} today={today} first={MORE} />
            )}
          </Choosing>
          {choosing ? (
            <ChoiceBar
              commitments={kept}
              chosen={chosen}
              shown={shown}
              onChoose={setChosen}
              onDone={stopChoosing}
            />
          ) : null}
        </>
      )}
    </div>
  );
}

/** A commitment's key, the same in every list. */
const keyOf = (commitment: JournalCommitment) =>
  `${commitment.itemId ?? "m"}-${commitment.markId ?? "i"}`;

/** Several commitments being chosen at once (Téo, 2026-12-02); null while they are not. */
const Choosing = createContext<{
  readonly chosen: ReadonlySet<string>;
  readonly toggle: (key: string) => void;
} | null>(null);

function Row({ commitment, today }: { commitment: JournalCommitment; today: string }) {
  const choosing = use(Choosing);
  const key = keyOf(commitment);
  return (
    <CommitmentRow
      commitment={commitment}
      today={today}
      showDay
      select={
        choosing === null
          ? undefined
          : { chosen: choosing.chosen.has(key), onToggle: () => choosing.toggle(key) }
      }
    />
  );
}

function OpenBoard({
  commitments,
  today,
}: {
  commitments: readonly JournalCommitment[];
  today: string;
}) {
  const sides = commitmentSides(commitments);
  if (sides.owe.length === 0 && sides.owed.length === 0 && sides.others.length === 0) {
    return (
      <EmptyCommitments title={m.commitments_none_open()} line={m.commitments_none_open_line()} />
    );
  }
  return (
    <div className="flex flex-col gap-l">
      {/* What I have to do beside what is owed to me (Téo, 2026-12-02); one under the other when narrow. */}
      <div className="@container">
        <div className="grid grid-cols-1 items-start gap-x-xl gap-y-l @min-[48rem]:grid-cols-2">
          <Side title={m.commitments_owe()} commitments={sides.owe} today={today} />
          <Side title={m.commitments_owed()} commitments={sides.owed} today={today} />
        </div>
      </div>
      {sides.others.length === 0 ? null : (
        <Collapsible>
          <CollapsibleTrigger className="self-start text-body-s text-cte-text-muted">
            {m.journal_commitments_others({ count: sides.others.length })}
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <PagedList items={sides.others} today={today} first={FIRST} />
          </CollapsiblePanel>
        </Collapsible>
      )}
    </div>
  );
}

/** One column: its title and count, then its commitments by when they are due. */
function Side({
  title,
  commitments,
  today,
}: {
  title: string;
  commitments: readonly JournalCommitment[];
  today: string;
}) {
  const board = commitmentBoard(commitments, today);
  const groups = [
    { key: "late", title: m.commitments_late(), items: board.late },
    { key: "soon", title: m.commitments_soon(), items: board.soon },
    { key: "later", title: m.commitments_later(), items: board.later },
    { key: "undated", title: m.commitments_undated(), items: board.undated },
  ].filter((group) => group.items.length > 0);
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-m">
      <h2 className="flex items-baseline gap-xs font-display font-medium text-display-xxs">
        {title}
        <span className="font-body text-body-s tabular-nums text-cte-text-muted">
          {commitments.length}
        </span>
      </h2>
      {groups.length === 0 ? (
        <p className="text-body-s text-cte-text-muted">{m.commitments_side_none()}</p>
      ) : (
        groups.map((group) => (
          // Each group folds to its line and count (Téo, 2026-12-02).
          <Collapsible key={group.key} defaultOpen className="flex flex-col gap-xs">
            <CollapsibleTrigger className={cn(headingClassName, "self-start")}>
              <span className="flex items-center gap-xs">
                {group.title}
                {/* A small badge, so « 7 jours » and its count do not run together (Téo, 2026-12-02). */}
                <span className="corner-xs bg-neutral-3 px-xs text-body-xs tabular-nums text-cte-text">
                  {group.items.length}
                </span>
              </span>
            </CollapsibleTrigger>
            {/* A tighter card than the default one (Téo, 2026-12-02). */}
            {/* Open, it lets a row's floating actions reach above its top edge. */}
            <CollapsiblePanel className="data-open:overflow-visible [&>[data-slot=collapsible-content]]:p-xs">
              <PagedList items={group.items} today={today} first={FIRST} inCard />
            </CollapsiblePanel>
          </Collapsible>
        ))
      )}
    </section>
  );
}

/** Undated and older than this: the ones that linger, to clear in one go. */
const STALE_MS = 30 * 86_400_000;

/**
 * The bar of a choice of commitments, at the bottom of the page: how many,
 * « Fait » or « Retirer » for them all at once, each undone from the toast;
 * and the lingering ones (no date, over 30 days) chosen in one click.
 */
function ChoiceBar({
  commitments,
  chosen,
  shown,
  onChoose,
  onDone,
}: {
  commitments: readonly JournalCommitment[];
  chosen: ReadonlySet<string>;
  shown: "open" | "done";
  onChoose: (chosen: ReadonlySet<string>) => void;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const toasts = useToastManager();
  const [pending, setPending] = useState(false);
  const picked = commitments.filter((commitment) => chosen.has(keyOf(commitment)));
  const stale = commitments.filter(
    (commitment) => commitment.due === null && Date.now() - commitment.startMs > STALE_MS,
  );
  const apply = async (status: "done" | "dismissed" | "open") => {
    setPending(true);
    const back: {
      itemId: number | null;
      markId: number | null;
      status: JournalCommitment["status"];
    }[] = [];
    try {
      for (const commitment of picked) {
        const result = await orpc.journal.mark.call({
          itemId: commitment.itemId,
          markId: commitment.markId,
          change: { status },
        });
        back.push({ itemId: commitment.itemId, markId: result.markId, status: commitment.status });
      }
    } catch (error) {
      toasts.add({ title: errorMessage(error) });
    } finally {
      setPending(false);
      await queryClient.invalidateQueries({ queryKey: orpc.journal.key() });
    }
    onDone();
    toasts.add({
      title:
        status === "dismissed"
          ? m.commitments_removed({ count: back.length })
          : m.commitments_marked({ count: back.length }),
      actionProps: {
        children: m.journal_undo(),
        onClick: () =>
          void Promise.all(
            back.map((each) =>
              orpc.journal.mark.call({
                itemId: each.itemId,
                markId: each.markId,
                change: { status: each.status },
              }),
            ),
          ).then(() => queryClient.invalidateQueries({ queryKey: orpc.journal.key() })),
      },
    });
  };
  return (
    // A border, no shadow, near the bottom (Téo, 2026-12-02), and its own way out.
    <div className="sticky bottom-xs z-[1] flex flex-wrap items-center gap-xs corner-m bg-cte-canvas p-xs ring-[1px] ring-neutral-4">
      <span className="px-xs font-medium tabular-nums">
        {m.commitments_chosen({ count: picked.length })}
      </span>
      {stale.length === 0 ? null : (
        <Button
          variant="ghost"
          className="text-cte-text-muted"
          onClick={() => onChoose(new Set(stale.map(keyOf)))}
        >
          {m.commitments_choose_stale({ count: stale.length })}
        </Button>
      )}
      <span className="ms-auto flex items-center gap-xs">
        <Button variant="ghost" onClick={onDone}>
          {m.cancel()}
        </Button>
        {shown === "open" ? (
          <Button
            variant="secondary"
            disabled={picked.length === 0}
            isPending={pending}
            onClick={() => void apply("done")}
          >
            {m.commitments_mark_done()}
          </Button>
        ) : (
          <Button
            variant="secondary"
            disabled={picked.length === 0}
            isPending={pending}
            onClick={() => void apply("open")}
          >
            {m.commitments_reopen()}
          </Button>
        )}
        <Button
          variant="danger"
          disabled={picked.length === 0}
          isPending={pending}
          onClick={() => void apply("dismissed")}
        >
          {m.commitments_remove()}
        </Button>
      </span>
    </div>
  );
}

/** Nothing in the list: a quiet place that says what will come there (Téo, 2026-12-02). */
function EmptyCommitments({ title, line }: { title: string; line: string }) {
  return (
    <div className="flex flex-col items-center gap-s corner-m bg-neutral-2 px-l py-xxl text-center">
      <span
        aria-hidden
        className="flex size-[3rem] items-center justify-center corner-m bg-cte-canvas text-cte-text-muted shadow-s [&_svg]:size-[1.5rem]"
      >
        <CircleCheckIcon />
      </span>
      <p className="font-medium">{title}</p>
      <p className="max-w-[26rem] text-body-s text-cte-text-muted">{line}</p>
    </div>
  );
}

function Count({ value }: { value: number | undefined }) {
  return value === undefined ? null : (
    <span className="tabular-nums text-cte-text-muted">{value}</span>
  );
}

/** The first `first` commitments, and « Afficher N de plus » for the next ones. */
function PagedList({
  items,
  today,
  first,
  inCard = false,
}: {
  items: readonly JournalCommitment[];
  today: string;
  first: number;
  /** Inside a group's card: « Afficher plus » keeps within its edges. */
  inCard?: boolean;
}) {
  const [count, setCount] = useState(first);
  const rest = items.length - count;
  return (
    <div className="flex flex-col gap-xxs">
      <ul className="flex flex-col">
        {items.slice(0, count).map((commitment) => (
          <Row key={keyOf(commitment)} commitment={commitment} today={today} />
        ))}
      </ul>
      {rest <= 0 ? null : (
        <Button
          variant="ghost"
          className={cn("self-start text-cte-text-muted", !inCard && "-ms-s")}
          onClick={() => setCount((current) => current + MORE)}
        >
          {m.commitments_more({ count: Math.min(rest, MORE) })}
        </Button>
      )}
    </div>
  );
}
