import type { ChatExcerpt, EpisodeDetail } from "@sondine/api";
import { describe, expect, it } from "vitest";
import { clock } from "../../lib/labels";
import { excerptDocument, excerptHtml } from "../episode/transcript-export";
import { answerDocument, answerExcerpts, answerHtml } from "./answer-copy";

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

describe("an excerpt as HTML", () => {
  const tricky = detail(["Le <b>prix</b> & les **frais**, vus sur sondine://episode/9."]);

  it("is built from the passage's data, every word escaped", () => {
    const html = excerptHtml([{ title: "Prix <b> & **frais**", detail: tricky }], "Excerpt") ?? "";
    expect(html.trimEnd().split("\n")).toEqual([
      "<h2>Prix &lt;b&gt; &amp; **frais**</h2>",
      expect.stringMatching(/^<p>.*2026 · .*<\/p>$/u),
      `<p><strong>Unknown voice</strong> · ${clock(AT)}<br>Le &lt;b&gt;prix&lt;/b&gt; &amp; les **frais**, vus sur sondine://episode/9.</p>`,
    ]);
  });

  it("holds every passage under its title, as the text does, and nothing without words", () => {
    const passages = [
      { title: "Paiement", detail: found.detail },
      { title: null, detail: detail(["Et la livraison."]) },
      { title: "Vide", detail: detail([]) },
    ];
    const html = excerptHtml(passages, "Excerpt") ?? "";
    expect(html.match(/<h2>[^<]*<\/h2>/gu)).toEqual(["<h2>Paiement</h2>", "<h2>Excerpt</h2>"]);
    expect(excerptDocument(passages, "Excerpt")?.match(/^## .*$/gmu)).toEqual([
      "## Paiement",
      "## Excerpt",
    ]);
    expect(excerptHtml([{ title: "Vide", detail: detail([]) }], "Excerpt")).toBeNull();
  });
});

describe("an answer as HTML", () => {
  it("writes the answer's blocks, each excerpt by its HTML, a missing one by its line", () => {
    const html = answerHtml(answer, lookup, words);
    expect(html).toContain("<p>Voici la partie sur le paiement, à 14:39 :</p>");
    expect(html).toContain("<h2>Paiement</h2>");
    expect(html).toContain("<br>Bon, le *paiement*, alors.</p>");
    expect(html).toContain("<p>Autre appel · Passage not found</p>");
    expect(html).toContain("<hr>");
    expect(html).toContain("<p>En bref : <strong>Stripe</strong> reste recommandé. Voir.</p>");
    expect(html).not.toContain("sondine:");
  });

  it("keeps lists, nested ones included, code and emphasis", () => {
    const text = [
      "## Suite",
      "1. Relire le `devis`",
      "2. *Appeler* la banque",
      "- Paiement",
      "  - à part",
      "    - plus loin",
      "[Paiement](sondine://excerpt/293?from=1&to=2)",
    ].join("\n");
    expect(answerHtml(text, lookup, words).split("\n").slice(0, 4)).toEqual([
      // A heading reads as a bold line, as on screen.
      "<p><strong>Suite</strong></p>",
      "<ol><li>Relire le <code>devis</code></li><li><em>Appeler</em> la banque</li></ol>",
      "<ul><li>Paiement</li><li>à part</li></ul>",
      // Past three spaces the app shows the line as written: so does the copy.
      "<p>    - plus loin</p>",
    ]);
    expect(answerHtml(text, lookup, words)).toContain("<h2>Paiement</h2>");
  });

  it("lets only http and https through as links, and no address of Sondine", () => {
    const text = [
      "Voir [le site](https://example.com/a?b=1&c=<2>) ou [ici](javascript:alert(1)).",
      "Et [là](sondine://episode/4?t=5), [ailleurs](SONDINE://episode/4) et ![logo](https://example.com/logo.png).",
      "Un <img src=x onerror=alert(1)> & <script>alert(1)</script>",
    ].join("\n");
    const html = answerHtml(text, lookup, words);
    expect(html).toContain('<a href="https://example.com/a?b=1&amp;c=&lt;2&gt;">le site</a>');
    expect(html).toContain("ici (javascript:alert(1)");
    expect(html).not.toContain('href="javascript');
    expect(html).not.toMatch(/sondine:/iu);
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
    expect(html).toContain("Un &lt;img src=x onerror=alert(1)&gt; &amp; &lt;script&gt;");
    expect(html.match(/<a /gu)).toHaveLength(2);
  });

  it("leaves the text form as it was", () => {
    expect(answerDocument(answer, lookup, words).split("\n")[0]).toBe(
      "Voici la partie sur le paiement, à 14:39 :",
    );
  });
});
