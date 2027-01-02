import type { TranscriptSegment } from "@sondine/api";
import { sameVoice, voiceOfLabel, type Voice } from "../../lib/voices";
import { groupTurns } from "./transcript-view";

// What the live text shows (live-text.tsx): its sentences in paragraphs, and
// the one being said.

/** A pause this long starts a new paragraph. */
const PAUSE_MS = 4_000;
/** A paragraph holds about this much speech before the next pause cuts it. */
const PARAGRAPH_MS = 60_000;

/**
 * A sentence's place in the list, whichever run wrote it: the live text is
 * written again every few seconds under new ids, and a sentence already there
 * must not be drawn anew.
 */
export const sentenceKey = (segment: TranscriptSegment) =>
  `${segment.trackRunId}:${segment.startMs}:${segment.endMs}:${segment.speakerLabel ?? ""}`;

export interface Paragraph {
  readonly key: string;
  /** Null for the sentence being said alone: it has no time yet. */
  readonly startMs: number | null;
  readonly indexes: readonly number[];
  /** Who says it, where voices are told apart. */
  readonly voice?: Voice;
}

/** The sentence being said now, and the label of the voice saying it. */
export interface Saying {
  /** Empty when nothing is being said. */
  readonly text: string;
  /** Null until the voice is known. */
  readonly speakerLabel: string | null;
}

function paragraphsOf(segments: readonly TranscriptSegment[]): Paragraph[] {
  const paragraphs: { key: string; startMs: number; indexes: number[] }[] = [];
  let lastEnd = Number.NEGATIVE_INFINITY;
  segments.forEach((segment, index) => {
    const last = paragraphs.at(-1);
    const pause = segment.startMs - lastEnd;
    const long = last !== undefined && segment.startMs - last.startMs > PARAGRAPH_MS;
    if (last === undefined || pause >= PAUSE_MS || (long && pause >= PAUSE_MS / 4)) {
      paragraphs.push({ key: sentenceKey(segment), startMs: segment.startMs, indexes: [index] });
    } else last.indexes.push(index);
    lastEnd = Math.max(lastEnd, segment.endMs);
  });
  return paragraphs;
}

/**
 * Whether a paragraph reads the same after the text was written again: an hour
 * holds hundreds, and only the last ones change.
 */
export function readsTheSame(
  a: Paragraph,
  before: readonly TranscriptSegment[],
  b: Paragraph,
  after: readonly TranscriptSegment[],
): boolean {
  if (a.key !== b.key || a.startMs !== b.startMs || a.indexes.length !== b.indexes.length) {
    return false;
  }
  if (
    a.voice === undefined || b.voice === undefined
      ? a.voice !== b.voice
      : !sameVoice(a.voice, b.voice)
  ) {
    return false;
  }
  return a.indexes.every((index, at) => {
    const one = before[index];
    const two = after[index];
    return (
      index === b.indexes[at] &&
      one !== undefined &&
      two !== undefined &&
      sentenceKey(one) === sentenceKey(two) &&
      one.text === two.text &&
      (one.highlights === two.highlights ||
        (one.highlights.length === 0 && two.highlights.length === 0))
    );
  });
}

/** What is written, by `voices` (by speaker label) where they are told apart, null elsewhere. */
export function writtenParagraphs(
  segments: readonly TranscriptSegment[],
  voices: ReadonlyMap<string, Voice> | null,
): readonly Paragraph[] {
  if (voices === null) return paragraphsOf(segments);
  return groupTurns(segments, voices).map((turn) => {
    const first = segments[turn.segments[0] ?? -1];
    return {
      key: first === undefined ? String(turn.key) : sentenceKey(first),
      startMs: turn.startMs,
      indexes: turn.segments,
      voice: turn.voice,
    };
  });
}

/** What is shown: `written`, as it is, and the sentence being said in the last paragraph. */
export function liveParagraphs(
  written: readonly Paragraph[],
  voices: ReadonlyMap<string, Voice> | null,
  saying: Saying,
): readonly Paragraph[] {
  if (saying.text === "") return written;
  const last = written.at(-1);
  if (voices === null) {
    // Nothing written yet: the words being said open the first paragraph.
    return last === undefined ? [{ key: "saying", startMs: Date.now(), indexes: [] }] : written;
  }
  const voice = voiceOfLabel(voices, saying.speakerLabel);
  return voice.kind !== "unknown" && last?.voice !== undefined && sameVoice(last.voice, voice)
    ? written
    : [...written, { key: "saying", startMs: null, indexes: [], voice }];
}
