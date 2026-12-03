import { applyVocabulary, namesWrittenIn, type Vocabulary } from "@sondine/core";

// What a dictation delivers (ADR 056): the engine's text, trimmed, then
// spelled with the Vocabulary (ADR 046): the user's names, and the forms
// they said the engine mishears.

/** The text a dictation delivers. */
export function dictationOutput(engineText: string, vocabulary: Vocabulary): string {
  const trimmed = engineText.replace(/\s+/gu, " ").trim();
  if (trimmed === "") return "";
  const { segment } = applyVocabulary({ text: trimmed }, vocabulary, namesWrittenIn([trimmed]));
  return segment.text.replace(/\s{2,}/gu, " ").trim();
}
