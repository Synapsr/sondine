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

/** A box's draft, with the key it belongs to. */
export interface KeyedDraft extends ComposerDraft {
  readonly key: string;
}

/**
 * The draft a box shows for `key`: the one it holds when it is that key's,
 * else that key's own from the store, so a box that moves to another
 * discussion or focus without being mounted again never carries its words
 * there.
 */
export function draftFor(held: KeyedDraft, key: string, drafts: Pick<Drafts, "read">): KeyedDraft {
  return held.key === key ? held : { key, ...drafts.read(key) };
}

export type Drafts = ReturnType<typeof makeDrafts>;

/** A box's words and picked model, read back when it shows again. */
export function useDraft(key: string, drafts: Drafts = windowDrafts) {
  const [held, setHeld] = useState<KeyedDraft>(() => ({ key, ...drafts.read(key) }));
  const draft = draftFor(held, key, drafts);
  // Another key: take its draft now (a render-time update), before anything is written.
  if (draft !== held) setHeld(draft);
  useEffect(() => {
    // Only a draft held for this key is written under it.
    if (held.key === key) drafts.write(key, { text: held.text, picked: held.picked });
  }, [drafts, key, held]);
  return {
    text: draft.text,
    picked: draft.picked,
    setText: (text: string) => setHeld((current) => ({ ...draftFor(current, key, drafts), text })),
    setPicked: (picked: ChatChoice | null) =>
      setHeld((current) => ({ ...draftFor(current, key, drafts), picked })),
  };
}

/** Puts words in a box before it shows (« Demander à Claude » from the agent's note); nothing is sent. */
export function prefillDraft(key: string, text: string, drafts: Drafts = windowDrafts): void {
  drafts.write(key, { ...drafts.read(key), text });
}
