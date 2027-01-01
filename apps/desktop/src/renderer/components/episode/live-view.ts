import type { TranscriptSegment } from "@sondine/api";
import { sameVoice, voiceOfLabel, type Voice } from "../../lib/voices";
import { groupTurns } from "./transcript-view";

// What the live text shows (live-text.tsx): its sentences in paragraphs, and
// the one being said.

/** A pause this long starts a new paragraph. */
const PAUSE_MS = 4_000;
/** A paragraph holds about this much speech before the next pause cuts it. */
const PARAGRAPH_MS = 60_000;

export interface Paragraph {
  readonly key: number;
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
  const paragraphs: { key: number; startMs: number; indexes: number[] }[] = [];
  let lastEnd = Number.NEGATIVE_INFINITY;
  segments.forEach((segment, index) => {
    const last = paragraphs.at(-1);
    const pause = segment.startMs - lastEnd;
    const long = last !== undefined && segment.startMs - last.startMs > PARAGRAPH_MS;
    if (last === undefined || pause >= PAUSE_MS || (long && pause >= PAUSE_MS / 4)) {
      paragraphs.push({ key: segment.id, startMs: segment.startMs, indexes: [index] });
    } else last.indexes.push(index);
    lastEnd = Math.max(lastEnd, segment.endMs);
  });
  return paragraphs;
}

/**
 * What is shown, the sentence being said in the last paragraph: `voices` by
 * speaker label where they are told apart, null elsewhere.
 */
export function liveParagraphs(
  segments: readonly TranscriptSegment[],
  voices: ReadonlyMap<string, Voice> | null,
  saying: Saying,
): readonly Paragraph[] {
  const written =
    voices === null
      ? paragraphsOf(segments)
      : groupTurns(segments, voices).map(
          (turn): Paragraph => ({
            key: turn.key,
            startMs: turn.startMs,
            indexes: turn.segments,
            voice: turn.voice,
          }),
        );
  if (saying.text === "") return written;
  const last = written.at(-1);
  if (voices === null) {
    // Nothing written yet: the words being said open the first paragraph.
    return last === undefined ? [{ key: 0, startMs: Date.now(), indexes: [] }] : written;
  }
  const voice = voiceOfLabel(voices, saying.speakerLabel);
  return voice.kind !== "unknown" && last?.voice !== undefined && sameVoice(last.voice, voice)
    ? written
    : [...written, { key: 0, startMs: null, indexes: [], voice }];
}
