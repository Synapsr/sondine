import type { UndoAction, UndoPlace, UndoSight, UndoStep } from "@sondine/api";
import { useToastManager } from "@sondine/ui/components/toast";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useCallback, useEffect, useRef } from "react";
import type { EditCommand } from "../../../shared/bridge";
import { errorMessage, orpc } from "../../core/orpc";
import { dayOf } from "../../lib/day";
import { dayAndTime } from "../../lib/labels";
import { m } from "../../paraglide/messages.js";
import { journalReading } from "../journal/journal-view";
import { usePlayer } from "../player/player-provider";

// Édition ▸ Annuler / Rétablir (⌘Z, ⇧⌘Z). Main sends both the menu and the
// keys here, so one press does one thing: in a text field (or an open
// editor, marked `data-edit-scope`) it undoes typing; anywhere else it asks
// core to undo the last edit (a split, a merge, a type, a correction, a
// name, the context, « Terminer », a word in the journal), says what was
// undone and where, and leaves an episode that no longer exists. ⌘Z never
// undoes unseen (ADR 017): the last edit, made a while ago somewhere this
// screen does not show, is only named, and a second ⌘Z undoes it.

/** Input types that hold no text: undo there is the window's. */
const NOT_TEXT = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

/** Whether ⌘Z belongs to what has focus (typing), not to the window's history. */
export function inTextScope(element: Element | null): boolean {
  if (element === null) return false;
  if (element.closest("[data-edit-scope]") !== null) return true;
  if (element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) return true;
  if (element instanceof HTMLInputElement) return !NOT_TEXT.has(element.type);
  return (
    element instanceof HTMLElement &&
    (element.isContentEditable || element.getAttribute("role") === "textbox")
  );
}

const DONE: Record<EditCommand, Record<UndoAction, () => string>> = {
  undo: {
    split: m.undo_split,
    merge: m.undo_merge,
    kind: m.undo_kind,
    text: m.undo_text,
    name: m.undo_name,
    refusal: m.undo_refusal,
    "people-merge": m.undo_people_merge,
    profile: m.undo_profile,
    context: m.undo_context,
    "voice-merge": m.undo_voice_merge,
    end: m.undo_end,
    "commitment-done": m.undo_commitment_done,
    "commitment-open": m.undo_commitment_open,
    "commitment-dismiss": m.undo_commitment_dismiss,
    "line-dismiss": m.undo_line_dismiss,
    "journal-text": m.undo_text,
    "journal-due": m.undo_journal_due,
    "done-decline": m.undo_refusal,
  },
  redo: {
    split: m.redo_split,
    merge: m.redo_merge,
    kind: m.redo_kind,
    text: m.redo_text,
    name: m.redo_name,
    refusal: m.redo_refusal,
    "people-merge": m.redo_people_merge,
    profile: m.redo_profile,
    context: m.redo_context,
    "voice-merge": m.redo_voice_merge,
    end: m.redo_end,
    "commitment-done": m.redo_commitment_done,
    "commitment-open": m.redo_commitment_open,
    "commitment-dismiss": m.redo_commitment_dismiss,
    "line-dismiss": m.redo_line_dismiss,
    "journal-text": m.redo_text,
    "journal-due": m.redo_journal_due,
    "done-decline": m.redo_refusal,
  },
};

/** What an edit is, to name it before it is undone elsewhere. */
const WHAT: Record<UndoAction, () => string> = {
  split: m.undo_what_split,
  merge: m.undo_what_merge,
  kind: m.undo_what_kind,
  text: m.undo_what_text,
  name: m.undo_what_name,
  refusal: m.undo_what_refusal,
  "people-merge": m.undo_what_people_merge,
  profile: m.undo_what_profile,
  context: m.undo_what_context,
  "voice-merge": m.undo_what_voice_merge,
  end: m.undo_what_end,
  "commitment-done": m.undo_what_commitment_done,
  "commitment-open": m.undo_what_commitment_open,
  "commitment-dismiss": m.undo_what_commitment_dismiss,
  "line-dismiss": m.undo_what_line_dismiss,
  "journal-text": m.undo_what_journal_text,
  "journal-due": m.undo_what_journal_due,
  "done-decline": m.undo_what_done_decline,
};

/** How long a notice of an edit, or of one elsewhere, stays: a second ⌘Z counts while it shows. */
export const UNDO_NOTICE_MS = 8000;

const EPISODE_PATH = /^\/episode\/(\d+)/u;
const PERSON_PATH = /^\/people\/(\d+)/u;
/** Screens that show journal lines or commitments. */
const JOURNAL_PATHS = new Set(["/", "/journal", "/commitments"]);

/** What a screen shows, for core to tell an edit in sight from one elsewhere. */
export function sightOf(pathname: string): UndoSight {
  const episode = EPISODE_PATH.exec(pathname)?.[1];
  const person = PERSON_PATH.exec(pathname)?.[1];
  return {
    episodeIds: episode === undefined ? [] : [Number(episode)],
    personIds: person === undefined ? [] : [Number(person)],
    // An episode's page lists its commitments too.
    journal: JOURNAL_PATHS.has(pathname) || episode !== undefined,
  };
}

/** Where an edit was, in a few words: the line, the conversation, the person. */
export function placeLabel(place: UndoPlace, nowMs: number): string | null {
  if (place === null) return null;
  switch (place.kind) {
    case "line": {
      const text = journalReading(place.text, place.voices);
      return place.others === 0
        ? m.undo_place_line({ text })
        : m.undo_place_others({ text, count: place.others });
    }
    case "episode":
      return m.undo_place_episode({ when: dayAndTime(place.startedAtMs, dayOf(nowMs)) });
    case "person":
      return place.self ? m.voice_self() : place.name;
  }
}

/** Shows a step's outcome, and leaves what it took away. */
function useSettle() {
  const queryClient = useQueryClient();
  const toasts = useToastManager();
  const router = useRouter();
  const player = usePlayer();
  /** The way to where an edit was. */
  const show = useCallback(
    (place: UndoPlace) => {
      if (place === null) return;
      void router.navigate(
        place.kind === "person"
          ? { to: "/people/$personId", params: { personId: String(place.personId) } }
          : { to: "/episode/$id", params: { id: String(place.episodeId) } },
      );
    },
    [router],
  );
  return useCallback(
    async (command: EditCommand, step: UndoStep) => {
      if (step.outcome === "nothing") return;
      if (step.outcome === "refused") {
        const changed = step.reason === "changed";
        toasts.add({
          title:
            command === "undo"
              ? changed
                ? m.undo_changed()
                : m.undo_impossible()
              : changed
                ? m.redo_changed()
                : m.redo_impossible(),
        });
        return;
      }
      const where = placeLabel(step.place, Date.now());
      if (step.outcome === "elsewhere") {
        const again = command === "undo" ? m.undo_again() : m.redo_again();
        const { place } = step;
        toasts.add({
          title:
            command === "undo"
              ? m.undo_elsewhere({ what: WHAT[step.action]() })
              : m.redo_elsewhere({ what: WHAT[step.action]() }),
          description: where === null ? again : `${where} · ${again}`,
          timeout: UNDO_NOTICE_MS,
          ...(place === null
            ? {}
            : { actionProps: { children: m.undo_show(), onClick: () => show(place) } }),
        });
        return;
      }
      toasts.add({
        title: DONE[command][step.action](),
        ...(where === null ? {} : { description: where }),
      });
      const gone = new Set(step.removed);
      const playing = player.getSnapshot().episodeId;
      if (playing !== null && gone.has(playing)) player.stop();
      const shown = EPISODE_PATH.exec(router.state.location.pathname)?.[1];
      const [kept] = step.kept;
      if (shown !== undefined && gone.has(Number(shown)) && kept !== undefined) {
        await router.navigate({
          to: "/episode/$id",
          params: { id: String(kept) },
          replace: true,
        });
      }
      // A person the step took away (a merge redone, a new name undone): their
      // page opens the one who stays in a merge, People otherwise.
      const person = PERSON_PATH.exec(router.state.location.pathname)?.[1];
      const stays = step.action === "people-merge" ? step.keptPeople[0] : undefined;
      if (person !== undefined && step.removedPeople.includes(Number(person))) {
        queryClient.removeQueries({ queryKey: orpc.people.get.key() });
        await router.navigate(
          stays === undefined
            ? { to: "/people", replace: true }
            : { to: "/people/$personId", params: { personId: String(stays) }, replace: true },
        );
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: orpc.episodes.key() }),
        queryClient.invalidateQueries({ queryKey: orpc.search.key() }),
        queryClient.invalidateQueries({ queryKey: orpc.people.key() }),
        queryClient.invalidateQueries({ queryKey: orpc.journal.key() }),
      ]);
    },
    [player, queryClient, router, show, toasts],
  );
}

/**
 * A notice's « Annuler »: that edit, the same step as ⌘Z (it then leaves the
 * history for ⇧⌘Z), wherever it is in the history.
 */
export function useUndoStep(): (step: number) => void {
  const settle = useSettle();
  const toasts = useToastManager();
  return useCallback(
    (step: number) =>
      void orpc.history.undo
        .call({ step })
        .then((result) => settle("undo", result))
        .catch((error: unknown) => toasts.add({ title: errorMessage(error) })),
    [settle, toasts],
  );
}

export function useEditCommands(): void {
  const toasts = useToastManager();
  const router = useRouter();
  const settle = useSettle();
  /** An edit named elsewhere: the same key again, while its notice shows, does it. */
  const named = useRef<{ command: EditCommand; untilMs: number } | null>(null);

  useEffect(() => {
    return window.sondine.onEditCommand((command) => {
      if (inTextScope(document.activeElement)) {
        // oxlint-disable-next-line typescript/no-deprecated -- the only way to reach a field's own undo.
        document.execCommand(command);
        return;
      }
      const again = named.current;
      const confirmed = again !== null && again.command === command && Date.now() < again.untilMs;
      named.current = null;
      const sight = confirmed ? {} : { sight: sightOf(router.state.location.pathname) };
      // Every press counts: core takes the steps one after the other, in order.
      const step =
        command === "undo" ? orpc.history.undo.call(sight) : orpc.history.redo.call(sight);
      void step
        .then((result) => {
          if (result.outcome === "elsewhere") {
            named.current = { command, untilMs: Date.now() + UNDO_NOTICE_MS };
          }
          return settle(command, result);
        })
        .catch((error: unknown) => toasts.add({ title: errorMessage(error) }));
    });
  }, [router, settle, toasts]);
}
