import type { ContextAnnotation } from "@sondine/api";
import { m } from "../../paraglide/messages.js";

// An annotation's film in the conversation (ADR 065), environment-free so it
// is tested in Node: which piece of film shows at a moment of the
// annotation, and where in it; the ink at that moment, as Hex draws it (a
// stroke grows as it was drawn, stays 650 ms once lifted, then fades over
// as long again); and what was said around a keyframe.

type Piece = ContextAnnotation["pieces"][number];
type Stroke = ContextAnnotation["strokes"][number];

/** What the film shows `tMs` into the annotation. */
export type FilmPlace =
  /** Piece `index`, `seconds` into it. */
  | { readonly kind: "piece"; readonly index: number; readonly seconds: number }
  /** Between pieces, or after the last: the last frame of piece `index`. */
  | { readonly kind: "held"; readonly index: number }
  /** No piece yet (before the first), or none at all. */
  | { readonly kind: "none" };

/** Pieces in their order on the annotation's clock. */
export function filmPlace(pieces: readonly Piece[], tMs: number): FilmPlace {
  let before = -1;
  for (const [index, piece] of pieces.entries()) {
    if (tMs < piece.startMs) break;
    if (tMs < piece.startMs + piece.durationMs) {
      return { kind: "piece", index, seconds: (tMs - piece.startMs) / 1_000 };
    }
    before = index;
  }
  return before === -1 ? { kind: "none" } : { kind: "held", index: before };
}

/** How far a paused film may be from the player's clock before it is set again, in seconds. */
export const FILM_DRIFT_S = 0.3;
/** How far a playing film may drift before it is set again; less is caught up by its speed. */
export const FILM_PLAYING_DRIFT_S = 1.5;
/** How much faster or slower a playing film runs to catch up a small drift. */
const FILM_CATCH_UP = 0.1;

/**
 * How the film follows the player: where to seek, if anywhere, and at what
 * speed to play. Never a seek while one is under way: a 60 fps screen film
 * seeks to the frame from its last keyframe, a few hundred ms here, and a new
 * seek each time the player moved on would keep it seeking, never showing a
 * frame (the black panel of Téo's fourth test). A playing film within
 * `FILM_PLAYING_DRIFT_S` runs a little faster or slower instead.
 */
export function filmSync(input: {
  readonly current: number;
  readonly want: number;
  readonly seeking: boolean;
  readonly playing: boolean;
  readonly rate: number;
}): { readonly seekTo: number | null; readonly playbackRate: number } {
  const drift = input.want - input.current;
  if (input.seeking) return { seekTo: null, playbackRate: input.rate };
  if (!input.playing) {
    return { seekTo: Math.abs(drift) > FILM_DRIFT_S ? input.want : null, playbackRate: input.rate };
  }
  if (Math.abs(drift) > FILM_PLAYING_DRIFT_S)
    return { seekTo: input.want, playbackRate: input.rate };
  const nudge = Math.min(Math.max(drift * 0.5, -FILM_CATCH_UP), FILM_CATCH_UP);
  return { seekTo: null, playbackRate: input.rate * (1 + nudge) };
}

/** Which piece the panel shows at `place`: its own, the one held, or the first before any. */
export function shownPiece(place: FilmPlace): number {
  return place.kind === "none" ? 0 : place.index;
}

/** Lifted ink stays this long, then fades over as long again (Hex's 650 ms). */
export const INK_HOLD_MS = 650;
export const INK_FADE_MS = 650;

/** A lifted stroke's opacity `ageMs` after it lifted: whole for 650 ms, then (1 − t)². */
export function inkAlpha(ageMs: number): number {
  if (ageMs <= INK_HOLD_MS) return 1;
  const t = Math.min(Math.max((ageMs - INK_HOLD_MS) / INK_FADE_MS, 0), 1);
  return (1 - t) * (1 - t);
}

export interface InkAt {
  /** An SVG path on the 0–10,000 box. */
  readonly path: string;
  readonly opacity: number;
}

/** A stroke `tMs` into the annotation: the part drawn by then, at its opacity; null when none shows. */
export function strokeAt(stroke: Stroke, tMs: number): InkAt | null {
  if (tMs < stroke.t0) return null;
  const opacity = tMs <= stroke.t1 ? 1 : inkAlpha(tMs - stroke.t1);
  if (opacity <= 0) return null;
  const points: string[] = [];
  for (let at = 0; at + 2 < stroke.pts.length; at += 3) {
    const [x = 0, y = 0, dt = 0] = stroke.pts.slice(at, at + 3);
    if (stroke.t0 + dt > tMs) break;
    points.push(`${points.length === 0 ? "M" : "L"}${x} ${y}`);
  }
  if (points.length === 0) return null;
  // One point is a dot: a line of no length, drawn with round caps.
  if (points.length === 1) points.push(points[0]?.replace("M", "L") ?? "");
  return { path: points.join(" "), opacity };
}

/** The ink showing `tMs` into the annotation. */
export function inkAt(strokes: readonly Stroke[], tMs: number): InkAt[] {
  return strokes.flatMap((stroke) => strokeAt(stroke, tMs) ?? []);
}

export interface SaidLine {
  readonly who: string;
  readonly text: string;
  readonly startMs: number;
}

/** The sentences of either track that overlap `fromMs`–`toMs` (wall clock), in order. */
export function saidBetween<
  T extends { readonly startMs: number; readonly endMs: number; readonly text: string },
>(segments: readonly T[], fromMs: number, toMs: number, who: (segment: T) => string): SaidLine[] {
  return segments
    .filter((segment) => segment.endMs > fromMs && segment.startMs < toMs)
    .toSorted((a, b) => a.startMs - b.startMs)
    .map((segment) => ({ who: who(segment), text: segment.text, startMs: segment.startMs }));
}

/** What a mark is, for people: « Cercle », « Flèche »… (agents read Hex's sentence). */
export const markLabel: Record<ContextAnnotation["marks"][number]["shape"], () => string> = {
  circle: m.context_annotation_mark_circle,
  underline: m.context_annotation_mark_underline,
  line: m.context_annotation_mark_line,
  arrow: m.context_annotation_mark_arrow,
  tap: m.context_annotation_mark_tap,
  pin: m.context_annotation_mark_pin,
  mark: m.context_annotation_mark_area,
  flag: m.context_annotation_mark_flag,
};

/** « 1:05 », the time into an annotation. */
export function filmClock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1_000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/**
 * The context pinned to each sentence, by segment id: an item on the
 * sentence it is pinned to; an annotation also on every sentence said while
 * it was filmed.
 */
export function pinsBySentence<
  T extends {
    readonly kind: string;
    readonly segmentId: number | null;
    readonly atMs: number;
    readonly annotation: { readonly durationMs: number } | null;
  },
>(
  context: readonly T[],
  segments: readonly { readonly id: number; readonly startMs: number; readonly endMs: number }[],
): Map<number, T[]> {
  const pins = new Map<number, T[]>();
  const pin = (segmentId: number, item: T) => {
    const list = pins.get(segmentId) ?? [];
    if (!list.includes(item)) list.push(item);
    pins.set(segmentId, list);
  };
  for (const item of context) {
    if (item.segmentId !== null) pin(item.segmentId, item);
    if (item.kind !== "annotation" || item.annotation === null) continue;
    const endMs = item.atMs + item.annotation.durationMs;
    for (const segment of segments) {
      if (segment.endMs > item.atMs && segment.startMs < endMs) pin(segment.id, item);
    }
  }
  return pins;
}
