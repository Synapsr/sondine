// Correcting a sentence by double-clicking it (Téo, 2026-12-02): the
// sentence becomes its field in place, the word double-clicked selected, so
// typing replaces it. No imports, so the transcript, the editor and their
// tests share it.

/** A range of the sentence's text, in UTF-16 units as a field counts them. */
export interface TextRange {
  readonly start: number;
  readonly end: number;
}

/**
 * The word a double-click selected, as a range of the sentence's text: within
 * it, without the spaces a double-click may take along. A range that holds
 * no word puts the caret at its start.
 */
export function wordRange(text: string, start: number, end: number): TextRange {
  let from = Math.max(0, Math.min(start, end, text.length));
  let to = Math.min(text.length, Math.max(start, end, from));
  while (from < to && /\s/u.test(text[from] ?? "")) from += 1;
  while (to > from && /\s/u.test(text[to - 1] ?? "")) to -= 1;
  return { start: from, end: to };
}

/** What a key does in the sentence's field: ↩ keeps, Esc cancels, ⇧↩ breaks the line. */
export function editKey(event: {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly isComposing: boolean;
}): "save" | "cancel" | null {
  // The input method's own Return and Escape choose its candidates.
  if (event.isComposing) return null;
  if (event.key === "Enter" && !event.shiftKey) return "save";
  if (event.key === "Escape") return "cancel";
  return null;
}

/**
 * Whether a double-click on a sentence opens it for correction: only where
 * the menu's « Corriger » is offered, with no modifier (they extend or choose
 * text), and not while sentences are chosen for deletion.
 */
export function opensEditor(
  event: {
    readonly shiftKey: boolean;
    readonly metaKey: boolean;
    readonly ctrlKey: boolean;
    readonly altKey: boolean;
  },
  editable: boolean,
  choosing: boolean,
): boolean {
  return (
    editable && !choosing && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey
  );
}
