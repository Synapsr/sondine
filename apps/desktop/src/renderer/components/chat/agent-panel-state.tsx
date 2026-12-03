import type { ChatFocus, ProactiveNote } from "@sondine/api";
import { useRouterState } from "@tanstack/react-router";
import { createContext, use, useMemo, useState, type ReactNode } from "react";
import { dayOf } from "../../lib/day";

// Whether the agent panel is open and which discussion it shows (ADR 037).
// The panel lives beside every screen, so its state is the window's, not a
// route's. A new discussion starts on the screen it opens on (its focus),
// limited to it from a conversation (ADR 052), with « Limiter » as the user
// set it before sending; once it exists, core keeps both with the discussion.
// Opened (⌘J, « Demander ») from a conversation the discussion shown is not
// about, the panel starts a new one there. It shows one discussion, or every
// one (the overview), from which one opens. When the agent spoke first
// (« Votre journée », ADR 027 amended 2026-12-03), a dot says so on
// « Demander », and the panel opens on its note until it is read.

export interface AgentPanelState {
  readonly open: boolean;
  /** Null for a new discussion. */
  readonly discussionId: number | null;
  /** Every discussion, in place of the one shown. */
  readonly overview: boolean;
  /** « Votre journée », in place of the discussion. */
  readonly noteShown: boolean;
  /** The agent's latest note, while the user wants one; null otherwise. */
  readonly note: ProactiveNote | null;
  /** A note the user has not opened: the dot on « Demander ». */
  readonly unread: boolean;
  /** The conversation, day or person on screen: where a new discussion starts. */
  readonly screenFocus: ChatFocus | null;
  /** « Limiter » for the new discussion, before its first message. */
  readonly newLimited: boolean;
  setNewLimited(limited: boolean): void;
  toggle(): void;
  close(): void;
  /**
   * Opens the panel on a discussion, or a new one (null), with the focus
   * the discussion started on when the caller knows it.
   */
  show(discussionId: number | null, focus?: ChatFocus | null): void;
  /** Opens the panel on every discussion. */
  showOverview(): void;
  /** Opens the panel on the agent's note. */
  showNote(): void;
}

const AgentPanelContext = createContext<AgentPanelState | null>(null);

/** A focus as a key: equal for the same conversation, day or person. */
export const focusKey = (focus: ChatFocus | null): string =>
  focus === null
    ? "all"
    : focus.kind === "episode"
      ? `episode:${focus.episodeId}`
      : focus.kind === "day"
        ? `day:${focus.day}`
        : `person:${focus.personId}`;

/**
 * « Limiter » before the user touches it (ADR 052): on for a conversation,
 * where the question is about it; off for a day, a person, or everything.
 */
export const limitedByDefault = (focus: ChatFocus | null): boolean => focus?.kind === "episode";

/** What ⌘J opens on: an unread note first, then as before. */
export function opensOnNote(note: ProactiveNote | null): boolean {
  return note !== null && !note.read;
}

/**
 * The discussion the panel opens on: a new one when it opens on a
 * conversation and the discussion shown started elsewhere (or nobody knows
 * where); otherwise the one shown.
 */
export function discussionOnOpen(
  shown: { readonly id: number; readonly focus: string | null } | null,
  screenFocus: ChatFocus | null,
): number | null {
  if (shown === null) return null;
  if (screenFocus?.kind !== "episode") return shown.id;
  return shown.focus === focusKey(screenFocus) ? shown.id : null;
}

export function AgentPanelProvider({
  children,
  note,
}: {
  children: ReactNode;
  /** The agent's latest note, from `chat.proactive` (the shell reads it). */
  note: ProactiveNote | null;
}) {
  const [open, setOpen] = useState(false);
  const [overview, setOverview] = useState(false);
  const [noteShown, setNoteShown] = useState(false);
  /** The discussion shown, with its focus's key when known. */
  const [shown, setShown] = useState<{ id: number; focus: string | null } | null>(null);
  /** « Limiter » as the user set it for a new discussion, on the focus they set it on. */
  const [limitChoice, setLimitChoice] = useState<{ focus: string; limited: boolean } | null>(null);
  const screenFocus = useScreenFocus();
  const value = useMemo<AgentPanelState>(() => {
    const key = focusKey(screenFocus);
    return {
      open,
      overview,
      noteShown: noteShown && note !== null,
      note,
      unread: opensOnNote(note),
      discussionId: shown?.id ?? null,
      screenFocus,
      newLimited: limitChoice?.focus === key ? limitChoice.limited : limitedByDefault(screenFocus),
      setNewLimited: (limited) => setLimitChoice({ focus: key, limited }),
      toggle: () => {
        if (open) {
          setOpen(false);
          return;
        }
        const id = discussionOnOpen(shown, screenFocus);
        if (id === null) setShown(null);
        setOverview(false);
        setNoteShown(opensOnNote(note));
        setOpen(true);
      },
      close: () => setOpen(false),
      show: (id, focus) => {
        setShown(id === null ? null : { id, focus: focus === undefined ? null : focusKey(focus) });
        // The next new discussion starts from the default again.
        if (id !== null) setLimitChoice(null);
        setOverview(false);
        setNoteShown(false);
        setOpen(true);
      },
      showOverview: () => {
        setOverview(true);
        setNoteShown(false);
        setOpen(true);
      },
      showNote: () => {
        setOverview(false);
        setNoteShown(true);
        setOpen(true);
      },
    };
  }, [open, overview, noteShown, note, shown, screenFocus, limitChoice]);
  return <AgentPanelContext value={value}>{children}</AgentPanelContext>;
}

export function useAgentPanel(): AgentPanelState {
  const state = use(AgentPanelContext);
  if (state === null) throw new Error("useAgentPanel outside AgentPanelProvider");
  return state;
}

/** The conversation, person or day on screen; null elsewhere (search, settings…). */
function useScreenFocus(): ChatFocus | null {
  const location = useRouterState({ select: (state) => state.location });
  return useMemo(() => screenFocus(location.pathname, location.search), [location]);
}

export function screenFocus(pathname: string, search: Record<string, unknown>): ChatFocus | null {
  const episode = /^\/episode\/(\d+)$/u.exec(pathname);
  if (episode?.[1] !== undefined) return { kind: "episode", episodeId: Number(episode[1]) };
  const person = /^\/people\/(\d+)$/u.exec(pathname);
  if (person?.[1] !== undefined) return { kind: "person", personId: Number(person[1]) };
  if (pathname === "/") {
    const day = typeof search["day"] === "string" ? search["day"] : null;
    return { kind: "day", day: day ?? dayOf(Date.now()) };
  }
  return null;
}
