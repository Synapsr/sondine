import type { TranscriptCorrectResult, TranscriptSegment } from "@sondine/api";
import { useToastManager } from "@sondine/ui/components/toast";
import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useRef, useState, type FocusEvent, type KeyboardEvent } from "react";
import { connection, errorMessage, orpc } from "../../core/orpc";
import { m } from "../../paraglide/messages.js";
import { getLocale } from "../../paraglide/runtime.js";
import { askToShowVocabulary, lessonsOf } from "../vocabulary/vocabulary-view";
import { editKey, type TextRange } from "./quick-edit";

// Correcting a segment's text in place (M2), from its menu or by a
// double-click, the word double-clicked selected. Enter saves, Escape cancels,
// leaving the field saves what changed; « Rétablir l'original » puts the
// engine's text back. The correction is the user's: search, exports and
// agents read it, and a new transcript of the same audio keeps it. Then a
// toast says what the Vocabulary learned (ADR 046), with « Voir le
// vocabulaire », or offers to add a name it could not learn because it does
// not sound like what was heard.

export interface SegmentTarget {
  readonly episodeId: number;
  /** The transcript version the segment is in. */
  readonly runId: number;
}

/** How editing ended: by key (focus goes back to the segment) or by leaving the field. */
export type EditEnd = "key" | "away";

export function SegmentEditor({
  target,
  segment,
  selection,
  onDone,
}: {
  target: SegmentTarget;
  segment: TranscriptSegment;
  /** The word a double-click chose; the caret at the end without one. */
  selection: TextRange | null;
  onDone: (end: EditEnd) => void;
}) {
  const queryClient = useQueryClient();
  const [text, setText] = useState(segment.text);
  const container = useRef<HTMLDivElement>(null);
  /** The word chosen, or the caret at the end, is placed on the field's first focus. */
  const placed = useRef(false);
  // Once closing, a blur (the field leaving the page) saves nothing more.
  const closing = useRef<EditEnd | null>(null);
  const refresh = async () => {
    onDone(closing.current ?? "key");
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: orpc.episodes.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.search.key() }),
    ]);
  };
  // A failed save keeps the draft open, with why.
  const reopen = () => {
    closing.current = null;
  };
  const toasts = useToastManager();
  const edit = useMutation(
    orpc.transcript.edit.mutationOptions({
      onSuccess: async (result) => {
        tellLessons(result, toasts, queryClient);
        await refresh();
      },
      onError: reopen,
    }),
  );
  const restore = useMutation(
    orpc.transcript.restore.mutationOptions({ onSuccess: refresh, onError: reopen }),
  );
  const pending = edit.isPending || restore.isPending;
  const error = edit.error ?? restore.error;
  const where = { ...target, segmentId: segment.id };

  const save = (end: EditEnd) => {
    if (closing.current !== null || pending) return;
    const next = text.trim();
    closing.current = end;
    if (next === "" || next === segment.text) {
      onDone(end);
      return;
    }
    edit.mutate({ ...where, text: next });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const action = editKey({
      key: event.key,
      shiftKey: event.shiftKey,
      isComposing: event.nativeEvent.isComposing,
    });
    if (action === null) return;
    // Escape ends the correction only: not a passage's choice nor a dialog around.
    event.preventDefault();
    event.stopPropagation();
    if (action === "save") {
      save("key");
    } else {
      closing.current = "key";
      onDone("key");
    }
  };

  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    // Moving to « Rétablir l'original » is not leaving.
    if (event.relatedTarget instanceof Node && container.current?.contains(event.relatedTarget)) {
      return;
    }
    save("away");
  };

  return (
    // ⌘Z inside the editor undoes typing, even from « Rétablir l'original ».
    // In the sentence's place, as wide: its words stay where they were.
    <div
      ref={container}
      data-edit-scope
      className="flex min-w-0 flex-1 flex-col gap-xxs"
      onBlur={onBlur}
    >
      <textarea
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- the pen asked for this field.
        autoFocus
        aria-label={m.episode_segment_text()}
        value={text}
        maxLength={2_000}
        readOnly={pending}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
        onFocus={(event) => {
          // Once: coming back from « Rétablir l'original » keeps where the user was.
          if (placed.current) return;
          placed.current = true;
          event.target.setSelectionRange(
            selection?.start ?? text.length,
            selection?.end ?? text.length,
          );
        }}
        className="field-sizing-content min-h-(--line-m) resize-none corner-s bg-neutral-2 px-xs py-xxs font-body font-regular text-body-m text-cte-text focus-ring"
      />
      <div className="flex flex-wrap items-baseline gap-s px-xs">
        <span className="text-body-xs text-cte-text-muted">{m.edit_keys()}</span>
        {segment.edited ? (
          <button
            type="button"
            disabled={pending}
            onClick={() => {
              closing.current = "key";
              restore.mutate(where);
            }}
            className="corner-xs text-body-s text-cte-text-muted underline underline-offset-4 focus-ring"
          >
            {m.episode_segment_restore()}
          </button>
        ) : null}
        {error === null ? null : (
          <span role="alert" className="text-body-s text-error">
            {errorMessage(error)}
          </span>
        )}
      </div>
    </div>
  );
}

type Toasts = ReturnType<typeof useToastManager>;

/** The names, each quoted, as one list: « Téo » et « Camille ». */
const quotedList = (words: readonly string[]) =>
  new Intl.ListFormat(getLocale(), { type: "conjunction" }).format(
    words.map((word) => m.vocabulary_quoted({ word })),
  );

/** The names learned, with « Voir le vocabulaire »: the dialog, the words marked (vocabulary-dialog.tsx). */
const tellLearned = (toasts: Toasts, words: readonly string[]) => {
  const id: string = toasts.add({
    title: m.vocabulary_learned({ words: quotedList(words) }),
    actionProps: {
      children: m.vocabulary_show(),
      onClick: () => {
        toasts.close(id);
        askToShowVocabulary(words);
      },
    },
  });
};

/**
 * What a correction taught, as toasts: the names Sondine writes the user's
 * way from now on, with « Voir le vocabulaire »; a name it could not learn,
 * with « Ajouter » to put it in the Vocabulary, then the way to see it. The
 * editor is gone by then: the actions call core and the shell themselves.
 */
function tellLessons(result: TranscriptCorrectResult, toasts: Toasts, queryClient: QueryClient) {
  for (const lesson of lessonsOf(result)) {
    if (lesson.kind === "learned") {
      tellLearned(toasts, lesson.words);
      continue;
    }
    const { word } = lesson;
    const id = toasts.add({
      title: m.vocabulary_unheard_title({ word }),
      description: m.vocabulary_unheard_description(),
      actionProps: {
        children: m.vocabulary_add(),
        onClick: () => {
          toasts.close(id);
          connection.client.vocabulary.add({ word }).then(
            () => {
              const added: string = toasts.add({
                title: m.vocabulary_added({ word }),
                actionProps: {
                  children: m.vocabulary_show(),
                  onClick: () => {
                    toasts.close(added);
                    askToShowVocabulary([word]);
                  },
                },
              });
              void queryClient.invalidateQueries({ queryKey: orpc.vocabulary.key() });
            },
            (error: unknown) => toasts.add({ title: errorMessage(error) }),
          );
        },
      },
    });
  }
}
