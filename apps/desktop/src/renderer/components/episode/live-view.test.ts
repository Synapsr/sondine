import type { TranscriptSegment } from "@sondine/api";
import { describe, expect, it } from "vitest";
import type { Voice } from "../../lib/voices";
import { liveParagraphs, readsTheSame, writtenParagraphs, type Saying } from "./live-view";

const START = Date.UTC(2027, 0, 1, 10);

const sentence = (id: number, atSec: number, speakerLabel: string | null): TranscriptSegment => ({
  id,
  startMs: START + atSec * 1000,
  endMs: START + (atSec + 2) * 1000,
  text: "Bonjour.",
  speakerLabel,
  trackRunId: 1,
  self: false,
  lang: null,
  edited: false,
  highlights: [],
  app: null,
  mediaMs: null,
});

const one: Voice = { kind: "other", number: 1 };
const two: Voice = { kind: "other", number: 2 };
const voices = new Map<string, Voice>([
  ["live/v1", one],
  ["live/v2", two],
]);
const nothing: Saying = { text: "", speakerLabel: null };

const shape = (segments: readonly TranscriptSegment[], saying: Saying) =>
  liveParagraphs(writtenParagraphs(segments, voices), voices, saying).map(
    ({ voice, indexes, startMs }) => [
      voice,
      indexes.length,
      startMs === null ? null : (startMs - START) / 1000,
    ],
  );

describe("the live text's paragraphs", () => {
  const talk = [sentence(1, 0, "live/v1"), sentence(2, 3, "live/v1"), sentence(3, 6, "live/v2")];

  it("gives each voice its turn", () => {
    expect(shape(talk, nothing)).toEqual([
      [one, 2, 0],
      [two, 1, 6],
    ]);
  });

  it("ends the last turn with what the same voice is saying", () => {
    expect(shape(talk, { text: "et donc", speakerLabel: "live/v2" })).toHaveLength(2);
  });

  it("opens a turn for another voice, and one without a name until it is known", () => {
    expect(shape(talk, { text: "et donc", speakerLabel: "live/v1" }).at(-1)).toEqual([
      one,
      0,
      null,
    ]);
    expect(shape(talk, { text: "et donc", speakerLabel: null }).at(-1)).toEqual([
      { kind: "unknown" },
      0,
      null,
    ]);
  });

  it("keeps its place when the text is written again under new ids", () => {
    const keys = (segments: readonly TranscriptSegment[]) =>
      writtenParagraphs(segments, voices).map(({ key }) => key);
    const again = talk.map((segment) => ({ ...segment, id: segment.id + 100 }));
    expect(keys([...again, sentence(104, 9, "live/v1")]).slice(0, 2)).toEqual(keys(talk));
  });

  it("draws again only the paragraphs that changed", () => {
    const again = [
      ...talk.map((segment) => ({ ...segment, id: segment.id + 100, highlights: [] })),
      sentence(104, 9, "live/v2"),
    ];
    const before = writtenParagraphs(talk, voices);
    const after = writtenParagraphs(again, voices);
    const same = before.map((paragraph, at) => {
      const next = after[at];
      return next !== undefined && readsTheSame(paragraph, talk, next, again);
    });
    expect(same).toEqual([true, false]);
    const corrected = again.map((segment, at) =>
      at === 1 ? { ...segment, text: "Oui." } : segment,
    );
    const [first] = writtenParagraphs(corrected, voices);
    const [old] = before;
    if (first === undefined || old === undefined) throw new Error("no paragraph");
    expect(readsTheSame(old, talk, first, corrected)).toBe(false);
  });

  it("is cut at the pauses, without voices, where nobody is told apart", () => {
    const plain = [sentence(1, 0, null), sentence(2, 3, null), sentence(3, 60, null)];
    const shown = liveParagraphs(writtenParagraphs(plain, null), null, {
      text: "et donc",
      speakerLabel: null,
    });
    expect(shown.map(({ indexes, voice }) => [indexes.length, voice])).toEqual([
      [2, undefined],
      [1, undefined],
    ]);
  });
});
