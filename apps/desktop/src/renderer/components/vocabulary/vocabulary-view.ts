// What a correction taught, as the window says it (ADR 046), and the
// Vocabulary it opens: « Voir le vocabulaire » on the toast shows the list
// in a dialog, the word just learned or added first and marked. No imports
// but types, so the editor, the dialog and their tests share it.

import type { TranscriptCorrectResult, VocabularyList } from "@sondine/api";

/** « Voir le vocabulaire » asks for the dialog, with the words to mark. */
export const SHOW_VOCABULARY = "sondine:show-vocabulary";

export function askToShowVocabulary(words: readonly string[]) {
  window.dispatchEvent(new CustomEvent<readonly string[]>(SHOW_VOCABULARY, { detail: words }));
}

/**
 * One toast of a correction's lessons. Each has one action, the user's next
 * step: a name learned is in the Vocabulary's spellings, so « Voir le
 * vocabulaire »; a name not heard is not, so « Ajouter », whose own toast
 * then shows the way to the list.
 */
export type Lesson =
  | { readonly kind: "learned"; readonly words: readonly string[]; readonly action: "show" }
  | { readonly kind: "unheard"; readonly word: string; readonly action: "add" };

export function lessonsOf(result: TranscriptCorrectResult): Lesson[] {
  const learned: Lesson[] =
    result.learned.length === 0 ? [] : [{ kind: "learned", words: result.learned, action: "show" }];
  return [
    ...learned,
    ...result.unheard.map((word): Lesson => ({ kind: "unheard", word, action: "add" })),
  ];
}

/** One spelling for the list's comparisons: without case or accents (ADR 046). */
export function wordKey(word: string): string {
  return word.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();
}

export interface VocabularyRow {
  readonly word: string;
  readonly note: string | null;
  /** Marked: the word the toast was about. */
  readonly marked: boolean;
  /**
   * Learned from a correction without being in the list nor a person's name:
   * Sondine writes it so, and « Ajouter » lets the journal's model read its
   * look-alikes too.
   */
  readonly learnedOnly: boolean;
}

/**
 * The dialog's rows: the marked words first, in the toast's order, then the
 * list's; and the People's names, each marked or not.
 */
export function vocabularyRows(
  list: Pick<VocabularyList, "words" | "people">,
  marked: readonly string[],
): { rows: VocabularyRow[]; people: { name: string; marked: boolean }[] } {
  const keys = new Set(marked.map(wordKey));
  const listed = list.words.map((entry) => ({
    word: entry.word,
    note: entry.note,
    marked: keys.has(wordKey(entry.word)),
    learnedOnly: false,
  }));
  const people = list.people.map((name) => ({ name, marked: keys.has(wordKey(name)) }));
  const known = new Set([...list.words.map((e) => e.word), ...list.people].map(wordKey));
  const seen = new Set<string>();
  const learned = marked.flatMap((word) => {
    const key = wordKey(word);
    if (known.has(key) || seen.has(key)) return [];
    seen.add(key);
    return [{ word, note: null, marked: true, learnedOnly: true }];
  });
  const order = marked.map(wordKey);
  const first = listed
    .filter((row) => row.marked)
    .toSorted((a, b) => order.indexOf(wordKey(a.word)) - order.indexOf(wordKey(b.word)));
  return {
    rows: [...learned, ...first, ...listed.filter((row) => !row.marked)],
    people,
  };
}
