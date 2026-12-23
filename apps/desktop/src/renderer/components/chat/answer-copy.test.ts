import type { ChatExcerpt, EpisodeDetail } from "@sondine/api";
import { describe, expect, it } from "vitest";
import { clock } from "../../lib/labels";
import { answerDocument, answerExcerpts } from "./answer-copy";

// Invented words; messages resolve to English in tests.

const AT = Date.UTC(2026, 11, 23, 13, 39, 37);

const detail = (texts: readonly string[]): EpisodeDetail => ({
  episode: {
    id: 293,
    state: "closed",
    context: "call",
    size: "conversation",
    sizeProvisional: false,
    analysisState: "complete",
    startedAtMs: AT,
    endedAtMs: AT + 600_000,
    voicedMs: 300_000,
    firstWords: null,
    speakerCount: 1,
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
  },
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
  segments: texts.map((text, index) => ({
    id: index + 1,
    trackRunId: 1,
    startMs: AT + index * 4_000,
    endMs: AT + index * 4_000 + 3_000,
    speakerLabel: null,
    self: true,
    text,
    lang: "fr",
    edited: false,
    highlights: [],
    app: null,
    mediaMs: null,
  })),
  analysis: null,
});

const words = { excerptTitle: "Excerpt", missing: "Passage not found" };
const answer = [
  "Voici la partie sur le paiement, à [14:39](sondine://episode/293?t=1798033177486) :",
  "",
  "[Paiement](sondine://excerpt/293?from=1&to=2)",
  "[Autre appel](sondine://excerpt/17?from=1&to=2)",
  "",
  "---",
  "",
  "En bref : **Stripe** reste recommandé. Voir sondine://episode/293.",
].join("\n");

const found: ChatExcerpt = { found: true, detail: detail(["Bon, le *paiement*, alors."]) };
const lookup = (ref: { episodeId: number }) =>
  ref.episodeId === 293 ? found : ({ found: false, reason: "not-read" } as const);

describe("an answer as copied", () => {
  it("names every passage of an answer, in order", () => {
    expect(answerExcerpts(answer).map((ref) => ref.episodeId)).toEqual([293, 17]);
  });

  it("writes each excerpt's words, a missing one by its line, and no address of Sondine", () => {
    const copied = answerDocument(answer, lookup, words);
    const lines = copied.split("\n");
    // The passage's date and times, as its card writes them.
    expect(lines[3]).toMatch(/2026 · /u);
    expect([...lines.slice(0, 3), ...lines.slice(4)]).toEqual([
      "Voici la partie sur le paiement, à 14:39 :",
      "",
      "## Paiement",
      "",
      // No voice named here: the transcript's own word for it.
      `**Unknown voice** · ${clock(AT)}`,
      "Bon, le \\*paiement\\*, alors.",
      "",
      "Autre appel · Passage not found",
      "",
      "---",
      "",
      "En bref : **Stripe** reste recommandé. Voir.",
      "",
    ]);
    expect(copied).not.toContain("sondine://");
  });

  it("keeps an answer without excerpts as the agent wrote it", () => {
    expect(answerDocument("Un **devis** à revoir.\n\n- un\n- deux", lookup, words)).toBe(
      "Un **devis** à revoir.\n\n- un\n- deux\n",
    );
  });

  it("keeps the indents and the spacing of the lines, a link into Sondine or not", () => {
    const nested = "- Paiement\n    - à  part\n    - vu à [14:39](sondine://episode/293), oui";
    expect(answerDocument(nested, lookup, words)).toBe(
      "- Paiement\n    - à  part\n    - vu à 14:39, oui\n",
    );
  });
});
