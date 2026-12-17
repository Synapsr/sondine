// The text of the Vocabulary editor (vocabulary-section.tsx): an imported
// file's words, and a row's « Entendu comme » field.

/** At most this many heard forms a word, of at most 100 characters (ADR 046, `vocabulary/4`). */
export const HEARD_AS_MAX = 10;
const HEARD_AS_LENGTH = 100;

/** A file's words: one a line, « mot, note » for a note. */
export function parseWords(text: string): { word: string; note: string | null }[] {
  return text.split(/\r?\n/u).flatMap((line) => {
    const [word = "", ...rest] = line.split(",");
    const note = rest.join(",").trim();
    return word.trim() === ""
      ? []
      : [{ word: word.trim().slice(0, 60), note: note === "" ? null : note.slice(0, 200) }];
  });
}

const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("fr");

/**
 * « Entendu comme »: forms between commas, spaces folded, once each without
 * case or accents, never the word itself, 10 at most.
 */
export function parseHeardAs(text: string, word: string): string[] {
  const seen = new Set([fold(word.trim())]);
  const out: string[] = [];
  for (const part of text.split(",")) {
    const form = part.replace(/\s+/gu, " ").trim().slice(0, HEARD_AS_LENGTH);
    if (form === "" || seen.has(fold(form))) continue;
    seen.add(fold(form));
    out.push(form);
  }
  return out.slice(0, HEARD_AS_MAX);
}

/** The forms as the field shows them. */
export const formatHeardAs = (heardAs: readonly string[]) => heardAs.join(", ");
