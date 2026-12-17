/**
 * What a row of Dictées offers (ADR 056): « Copier » only with the episode's
 * text, read again from core when copied; « Transcrire » for one without,
 * while its audio is kept and until it was transcribed here. What
 * « Transcrire » made was copied as core gave it, and is only shown.
 */
export function dictationActions(
  item: { readonly text: string; readonly audioGone: boolean },
  transcribed: string | null,
): { readonly copy: boolean; readonly transcribe: boolean } {
  const text = item.text !== "";
  return { copy: text, transcribe: !text && !item.audioGone && transcribed === null };
}
