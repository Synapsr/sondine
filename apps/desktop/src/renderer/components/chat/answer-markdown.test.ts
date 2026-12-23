import { describe, expect, it } from "vitest";
import {
  EXCERPT_TITLE_CHARS,
  episodeTarget,
  excerptTarget,
  parseAnswer,
  parseInline,
} from "./answer-markdown";

describe("answer markdown", () => {
  it("reads bold, italic, code and plain text, never HTML", () => {
    expect(parseInline("Un **devis** à *revoir* avec `curl` <img src=x>")).toEqual([
      { kind: "text", text: "Un " },
      { kind: "strong", children: [{ kind: "text", text: "devis" }] },
      { kind: "text", text: " à " },
      { kind: "em", children: [{ kind: "text", text: "revoir" }] },
      { kind: "text", text: " avec " },
      { kind: "code", text: "curl" },
      { kind: "text", text: " <img src=x>" },
    ]);
    // snake_case stays a word.
    expect(parseInline("search_transcripts")).toEqual([
      { kind: "text", text: "search_transcripts" },
    ]);
  });

  it("opens only Sondine's conversations; any other link stays text", () => {
    expect(parseInline("[10:05](sondine://episode/42?t=1794222300000)")).toEqual([
      {
        kind: "episode",
        episodeId: 42,
        atMs: 1794222300000,
        children: [{ kind: "text", text: "10:05" }],
      },
    ]);
    expect(parseInline("[site](https://example.com)")).toEqual([
      { kind: "link", url: "https://example.com", children: [{ kind: "text", text: "site" }] },
    ]);
    expect(episodeTarget("sondine://episode/0")).toBeNull();
    expect(episodeTarget("sondine://episode/7")).toEqual({ episodeId: 7, atMs: null });
    expect(episodeTarget("javascript:alert(1)")).toBeNull();
  });

  it("groups lines into paragraphs and lists, and reads a heading as a bold line", () => {
    const blocks = parseAnswer("### Jeudi\nOn se rappelle.\n\n- un\n- deux\n1. premier\n\nFin");
    expect(blocks.map((block) => block.kind)).toEqual(["paragraph", "list", "list", "paragraph"]);
    expect(blocks[0]).toEqual({
      kind: "paragraph",
      lines: [
        [{ kind: "strong", children: [{ kind: "text", text: "Jeudi" }] }],
        [{ kind: "text", text: "On se rappelle." }],
      ],
    });
    expect(blocks[1]).toMatchObject({ kind: "list", ordered: false });
    expect(blocks[2]).toMatchObject({ kind: "list", ordered: true });
  });

  describe("excerpts", () => {
    const link = (title: string, from = 1_000, to = 2_000, episode = 42) =>
      `[${title}](sondine://excerpt/${episode}?from=${from}&to=${to})`;

    it("reads a passage named alone on its line, and passages that follow each other as one", () => {
      const blocks = parseAnswer(
        `Voici le passage :\n\n${link("Paiement")}\n\n- ${link("Suite", 3_000, 4_000)}\n\nC'est tout.`,
      );
      expect(blocks.map((block) => block.kind)).toEqual(["paragraph", "excerpt", "paragraph"]);
      expect(blocks[1]).toEqual({
        kind: "excerpt",
        passages: [
          { title: "Paiement", episodeId: 42, fromMs: 1_000, toMs: 2_000 },
          { title: "Suite", episodeId: 42, fromMs: 3_000, toMs: 4_000 },
        ],
      });
    });

    it("keeps an empty title empty and cuts a very long one", () => {
      const [empty] = parseAnswer(link("  "));
      expect(empty).toMatchObject({ kind: "excerpt", passages: [{ title: null }] });
      const [long] = parseAnswer(link("Paiement ".repeat(40)));
      const title = long?.kind === "excerpt" ? long.passages[0]?.title : null;
      expect(title?.length).toBe(EXCERPT_TITLE_CHARS);
      expect(title?.endsWith("…")).toBe(true);
    });

    it("passes bounds in either order on, for core to read", () => {
      expect(excerptTarget("sondine://excerpt/42?from=9000&to=1000")).toEqual({
        episodeId: 42,
        fromMs: 9_000,
        toMs: 1_000,
      });
    });

    it("leaves a malformed link as text, and opens one named within a sentence", () => {
      expect(excerptTarget("sondine://excerpt/42?from=1000")).toBeNull();
      expect(excerptTarget("sondine://excerpt/0?from=1&to=2")).toBeNull();
      expect(parseAnswer(`${link("x").slice(0, -1)} et la suite`)[0]?.kind).toBe("paragraph");
      expect(parseInline(`Voir ${link("le passage")}.`)[1]).toEqual({
        kind: "episode",
        episodeId: 42,
        atMs: 1_000,
        children: [{ kind: "text", text: "le passage" }],
      });
    });

    it("holds back a passage's line still being written while the answer arrives", () => {
      const half = `Voici :\n\n[Paiement](sondine://excerpt/42?from=10`;
      expect(parseAnswer(half, { arriving: true }).map((block) => block.kind)).toEqual([
        "paragraph",
      ]);
      expect(parseAnswer("Voici :\n\n[Pai", { arriving: true })).toHaveLength(1);
      // Once the answer is done, what is left is text.
      expect(parseAnswer(half).map((block) => block.kind)).toEqual(["paragraph", "paragraph"]);
    });
  });

  it("reads « --- » alone on a line as a break, not as text", () => {
    expect(parseAnswer("Synthèse.\n\n---\n\nTexte.").map((block) => block.kind)).toEqual([
      "paragraph",
      "rule",
      "paragraph",
    ]);
    expect(parseAnswer("* * *")[0]?.kind).toBe("rule");
    expect(parseAnswer("- un")[0]?.kind).toBe("list");
  });
});
