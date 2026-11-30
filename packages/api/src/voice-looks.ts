// How a voice and a site show, the same in the window and on a paired phone
// (ADR 050, ADR 009): one rule here, so the iPhone never draws a voice in
// another colour or number than the Mac.

/** The voices' highlighters, `tint` 1 to 6 (tokens.css `--voice-1` to `--voice-6`). */
export const VOICE_TINTS = 6;

/** The highlighter a key gives: a person's id, or an unnamed voice's number. */
export const tintOfKey = (key: number): number => (Math.abs(key) % VOICE_TINTS) + 1;

/** A person's highlighter: the one the user chose (ADR 050), else the one their id gives. */
export const personTintNumber = (personId: number, chosen: number | null = null): number =>
  chosen !== null && chosen >= 1 && chosen <= VOICE_TINTS ? chosen : tintOfKey(personId);

/** A voice's number once the user's voice is taken out of the count (« Voix 1 »). */
export function voiceNumber(ordinal: number, selfOrdinal: number | null): number {
  return selfOrdinal !== null && ordinal > selfOrdinal ? ordinal - 1 : ordinal;
}

/** The sites whose mark Sondine shows in place of the browser's icon. */
export const SITE_BRANDS = ["youtube", "vimeo", "twitch"] as const;
export type SiteBrand = (typeof SITE_BRANDS)[number];

/**
 * The marks, by their exact site: the host without `www.` or `m.` (Téo,
 * 2026-11-27). YouTube Music (`music.youtube.com`), a private zone by
 * default, and every other site keep the browser.
 */
const MARKS: Readonly<Record<string, SiteBrand>> = {
  "youtube.com": "youtube",
  "youtu.be": "youtube",
  "vimeo.com": "vimeo",
  "twitch.tv": "twitch",
};

/** The mark of a page's site, or null. */
export const siteBrand = (site: string | null | undefined): SiteBrand | null =>
  site === null || site === undefined ? null : (MARKS[site] ?? null);
