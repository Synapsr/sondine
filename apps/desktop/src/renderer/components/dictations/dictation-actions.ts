/**
 * What a row of Dictées offers (ADR 056): « Copier » only with a text, the
 * analysis's or one « Transcrire » just made; « Transcrire » for one without,
 * while its audio is kept.
 */
export function dictationActions(
  item: { readonly text: string; readonly audioGone: boolean },
  transcribed: string | null,
): { readonly copy: boolean; readonly transcribe: boolean } {
  const text = item.text !== "" || transcribed !== null;
  return { copy: text, transcribe: !text && !item.audioGone };
}
