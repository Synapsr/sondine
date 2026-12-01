import type { ChatChoice, ChatFocus } from "@sondine/api";
import { useEffect, useState } from "react";
import { focusKey } from "./agent-panel-state";

// What the box holds before it is sent (Téo, 2026-12-01: going to the
// overview and back lost it): the words typed and the model and effort
// picked, kept by the window for each discussion, and for a new one on each
// focus, while the box is not on screen. Sending empties it; nothing is
// stored on disk.

export interface ComposerDraft {
  readonly text: string;
  /** The model and effort picked by hand; null keeps the discussion's own. */
  readonly picked: ChatChoice | null;
}

const EMPTY: ComposerDraft = { text: "", picked: null };

/** The draft's key: a discussion's id, or a new discussion on its focus. */
export const draftKey = (discussionId: number | null, focus: ChatFocus | null): string =>
  discussionId === null ? `new:${focusKey(focus)}` : `discussion:${discussionId}`;

export function makeDrafts() {
  const drafts = new Map<string, ComposerDraft>();
  return {
    read: (key: string): ComposerDraft => drafts.get(key) ?? EMPTY,
    write: (key: string, draft: ComposerDraft): void => {
      // An empty box keeps nothing.
      if (draft.text === "" && draft.picked === null) drafts.delete(key);
      else drafts.set(key, draft);
    },
    size: (): number => drafts.size,
  };
}

/** The window's drafts: they last as long as the window, never on disk. */
const windowDrafts = makeDrafts();

/** A box's words and picked model, read back when it shows again. */
export function useDraft(key: string, drafts = windowDrafts) {
  const [text, setText] = useState(() => drafts.read(key).text);
  const [picked, setPicked] = useState(() => drafts.read(key).picked);
  useEffect(() => drafts.write(key, { text, picked }), [drafts, key, text, picked]);
  return { text, setText, picked, setPicked };
}
