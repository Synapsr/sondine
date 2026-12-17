import type { UndoPlace, UndoStep } from "@sondine/api";
import { useToastManager } from "@sondine/ui/components/toast";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useCallback, useEffect } from "react";
import type { EditCommand } from "../../../shared/bridge";
import { errorMessage, orpc } from "../../core/orpc";
import { m } from "../../paraglide/messages.js";
import { usePlayer } from "../player/player-provider";
import {
  ELSEWHERE_NOTICE_ID,
  EPISODE_PATH,
  PERSON_PATH,
  UNDO_NOTICE_MS,
  sightOf,
  stepNotice,
  stepNoticeId,
  undoLedger,
} from "./undo-notice";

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

/**
 * A notice for an edit just made, with « Annuler » for its step, for
 * UNDO_NOTICE_MS (paused under the pointer). ⌘Z undoes the same step; once
 * it is undone, by either, the notice gives way to the undo's.
 */
export function useStepNotice(): (
  step: number,
  notice: { readonly title: string; readonly description?: string },
) => void {
  const toasts = useToastManager();
  const undo = useUndoStep();
  return useCallback(
    (step, notice) => {
      // Undone already (⌘Z while the journal read again): no « Annuler » left that does nothing.
      if (undoLedger.settled(step)) return;
      toasts.add({
        ...notice,
        id: stepNoticeId(step),
        timeout: UNDO_NOTICE_MS,
        actionProps: { children: m.journal_undo(), onClick: () => undo(step) },
      });
    },
    [toasts, undo],
  );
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
      if (undoLedger.settle(step)) toasts.close(ELSEWHERE_NOTICE_ID);
      const notice = stepNotice(command, step, Date.now());
      if (notice === null) return;
      if (notice.close !== null) toasts.close(notice.close);
      const { show: place } = notice;
      const elsewhere =
        step.outcome === "elsewhere"
          ? (() => {
              const named = step.step;
              undoLedger.name(command, named);
              return {
                id: ELSEWHERE_NOTICE_ID,
                timeout: UNDO_NOTICE_MS,
                // Its × or its time: a later ⌘Z looks again, from what the screen shows.
                onClose: () => undoLedger.unname(named),
              };
            })()
          : {};
      toasts.add({
        title: notice.title,
        ...(notice.description === null ? {} : { description: notice.description }),
        ...elsewhere,
        ...(place === null
          ? {}
          : { actionProps: { children: m.undo_show(), onClick: () => show(place) } }),
      });
      if (step.outcome !== "undone" && step.outcome !== "redone") return;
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

  useEffect(() => {
    return window.sondine.onEditCommand((command) => {
      if (inTextScope(document.activeElement)) {
        // oxlint-disable-next-line typescript/no-deprecated -- the only way to reach a field's own undo.
        document.execCommand(command);
        return;
      }
      // The same key again, while the notice naming an edit elsewhere shows:
      // that edit, by its id, never another that came on top meanwhile.
      const named = undoLedger.take(command);
      if (named !== null) toasts.close(ELSEWHERE_NOTICE_ID);
      const input =
        named === null ? { sight: sightOf(router.state.location.pathname) } : { step: named };
      // Every press counts: core takes the steps one after the other, in order.
      const step =
        command === "undo" ? orpc.history.undo.call(input) : orpc.history.redo.call(input);
      void step
        .then((result) => settle(command, result))
        .catch((error: unknown) => toasts.add({ title: errorMessage(error) }));
    });
  }, [router, settle, toasts]);
}
