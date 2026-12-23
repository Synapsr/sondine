import type { EpisodeDetail, EpisodeSummary, TranscriptSegment } from "@sondine/api";
import { describe, expect, it } from "vitest";
import { chatExcerpt } from "./chat-excerpt";

// An excerpt is written from what Sondine holds now, for an episode the
// discussion read as it still is (ADR 027).

const AT = Date.UTC(2026, 11, 23, 13, 40, 0);

const summary: EpisodeSummary = {
  id: 7,
  state: "closed",
  context: "call",
  size: "conversation",
  sizeProvisional: false,
  analysisState: "complete",
  startedAtMs: AT,
  endedAtMs: AT + 60_000,
  voicedMs: 40_000,
  firstWords: "Le processeur de paiement",
  speakerCount: 2,
  apps: [],
  people: [],
  recognized: [],
  live: false,
  page: null,
  phone: null,
  alsoRecordedBy: null,
  keptAtMs: null,
  note: false,
  tags: [],
};

const sentence = (id: number, fromS: number, toS: number, text: string): TranscriptSegment => ({
  id,
  trackRunId: 1,
  startMs: AT + fromS * 1000,
  endMs: AT + toS * 1000,
  speakerLabel: "S1",
  self: false,
  text,
  lang: "fr",
  edited: false,
  highlights: [],
  app: null,
  mediaMs: null,
});

const detailOf = (
  segments: readonly TranscriptSegment[],
  state: EpisodeSummary["state"] = "closed",
): EpisodeDetail => ({
  episode: { ...summary, state },
  kindOverride: null,
  requested: false,
  job: null,
  recognized: false,
  neighbours: { previous: null, next: null },
  tracks: [],
  speakers: [],
  context: [],
  privacy: { zones: [], kept: false, audioGone: false, noText: false },
  sameMoments: [],
  segments: [...segments],
  analysis: null,
});

const said = [
  sentence(1, 0, 10, "On commence par le recrutement."),
  sentence(2, 10, 20, "Bon, le processeur de paiement, alors."),
  sentence(3, 20, 30, "Stripe reste recommandé."),
  sentence(4, 30, 40, "Dernier point, le site."),
];
const input = (fromS: number, toS: number) => ({
  discussionId: 3,
  episodeId: 7,
  fromMs: AT + fromS * 1000,
  toMs: AT + toS * 1000,
});
const ids = (result: ReturnType<typeof chatExcerpt>) =>
  result.found ? result.detail.segments.map((segment) => segment.id) : result.reason;
const read = () => "read" as const;

describe("chatExcerpt", () => {
  it("takes the whole sentences the bounds touch, never a cut one", () => {
    const result = chatExcerpt(input(15, 25), { read, detail: () => detailOf(said) });
    expect(ids(result)).toEqual([2, 3]);
    expect(result.found && result.detail.segments[0]?.text).toBe(
      "Bon, le processeur de paiement, alors.",
    );
  });

  it("reads bounds given the wrong way round", () => {
    expect(ids(chatExcerpt(input(25, 15), { read, detail: () => detailOf(said) }))).toEqual([2, 3]);
  });

  it("names the sentence said at one instant", () => {
    expect(ids(chatExcerpt(input(12, 12), { read, detail: () => detailOf(said) }))).toEqual([2]);
  });

  it("says nothing was said between bounds in a silence or past the end", () => {
    expect(ids(chatExcerpt(input(50, 60), { read, detail: () => detailOf(said) }))).toBe("empty");
  });

  it("shows nothing of an episode this discussion did not read, or that changed since", () => {
    expect(
      ids(chatExcerpt(input(0, 40), { read: () => "not-read", detail: () => detailOf(said) })),
    ).toBe("not-read");
    expect(
      ids(chatExcerpt(input(0, 40), { read: () => "changed", detail: () => detailOf(said) })),
    ).toBe("changed");
    // Gone between the check and the read: nothing either.
    expect(ids(chatExcerpt(input(0, 40), { read, detail: () => null }))).toBe("changed");
  });

  it("shows what an ongoing conversation holds so far", () => {
    const result = chatExcerpt(input(0, 3_600), {
      read,
      detail: () => detailOf(said.slice(0, 2), "open"),
    });
    expect(ids(result)).toEqual([1, 2]);
    expect(result.found && result.detail.episode.state).toBe("open");
  });

  it("writes the transcript made again since, word for word, not what was read", () => {
    const again = said.map((segment) =>
      segment.id === 3
        ? { ...segment, id: 30, text: "Stripe reste l'option recommandée." }
        : segment,
    );
    const result = chatExcerpt(input(20, 30), { read, detail: () => detailOf(again) });
    expect(result.found && result.detail.segments.map((segment) => segment.text)).toEqual([
      "Stripe reste l'option recommandée.",
    ]);
  });
});
