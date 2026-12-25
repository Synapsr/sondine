/**
 * What a row of Dictées offers (ADR 056): « Copier » wherever a text is
 * shown, read again from core when copied (the episode's own, or what
 * « Transcrire » made, which core forgets with a deletion); « Transcrire »
 * for one without, while its audio is kept and until it was transcribed here.
 */
export function dictationActions(
  item: { readonly text: string; readonly audioGone: boolean },
  transcribed: string | null,
): { readonly copy: boolean; readonly transcribe: boolean } {
  const text = item.text !== "";
  return {
    copy: text || transcribed !== null,
    transcribe: !text && !item.audioGone && transcribed === null,
  };
}
