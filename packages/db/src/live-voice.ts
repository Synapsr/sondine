/**
 * The label of a voice told apart live (ADR 068): `voice` is its number in
 * the conversation, on whichever track it is heard, and its speaker's ordinal
 * however often the text is published again.
 */
export const liveVoiceLabel = (voice: number): string => `live/v${voice}`;

/** Every live voice's label, as SQLite's GLOB matches it. */
export const LIVE_VOICE_GLOB = "live/v[0-9]*";

/** The number in a live voice's label; null for any other speaker's. */
export function liveVoiceOf(label: string): number | null {
  const found = /^live\/v(\d+)$/u.exec(label)?.[1];
  return found === undefined ? null : Number(found);
}
