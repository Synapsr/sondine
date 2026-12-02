import type { TextRange } from "@sondine/api";

// Search highlights come as UTF-16 ranges over the original text (ADR 016,
// Search); this cuts the text into plain and matched parts to render.

export interface TextPart {
  readonly text: string;
  readonly match: boolean;
}

/**
 * A matched word, as a highlighter pen marks it (Téo, 2026-12-02): a bright
 * stroke, ragged at its ends, a little wider than the word (styles.css,
 * `.marker`). The current match is the same stroke, stronger.
 */
export const matchClassName = "marker text-cte-text";
export const currentMatchClassName = "marker marker-strong text-cte-text";

/** `text` in order, matched parts flagged; ranges outside the text are clamped. */
export function highlightParts(text: string, ranges: readonly TextRange[]): TextPart[] {
  const parts: TextPart[] = [];
  let at = 0;
  for (const range of ranges) {
    const start = Math.min(Math.max(range.start, at), text.length);
    const end = Math.min(Math.max(range.end, start), text.length);
    if (start > at) parts.push({ text: text.slice(at, start), match: false });
    if (end > start) parts.push({ text: text.slice(start, end), match: true });
    at = end;
  }
  if (at < text.length) parts.push({ text: text.slice(at), match: false });
  return parts;
}
