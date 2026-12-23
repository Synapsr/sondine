import type { ChatExcerpt } from "@sondine/api";
import { excerptDocument } from "../episode/transcript-export";
import { excerptLine, type ExcerptRef } from "./answer-markdown";

// An agent's whole answer as « Copier la réponse » copies it (ADR 027): its
// Markdown as the agent wrote it, each excerpt replaced by the words Sondine
// wrote for it (the same document as its card's « Copier »), one not found
// by its line, and every link into Sondine by its text alone: what is
// pasted elsewhere never holds a `sondine://` address.

/** Every passage an answer names, in order. */
export function answerExcerpts(text: string): ExcerptRef[] {
  return text
    .replace(/\r\n?/gu, "\n")
    .split("\n")
    .flatMap((line) => {
      const ref = excerptLine(line.trimEnd());
      return ref === null ? [] : [ref];
    });
}

/** Two lines naming the same passage (a title aside). */
export const samePassage = (a: ExcerptRef, b: ExcerptRef): boolean =>
  a.episodeId === b.episodeId && a.fromMs === b.fromMs && a.toMs === b.toMs;

/** A link into Sondine by its text; a bare address of Sondine, dropped. */
function withoutSondineLinks(line: string): string {
  return (
    line
      .replace(/\[([^\]\n]*)\]\(\s*sondine:\/\/[^)\s]*\s*\)/gu, "$1")
      // A bare address goes with the space before it; the punctuation after it stays.
      .replace(/\s?<?sondine:\/\/[^\s)>]*[^\s)>.,;:!?]>?/gu, "")
      .replace(/[ \t]{2,}/gu, " ")
      .trimEnd()
  );
}

export function answerDocument(
  text: string,
  excerpt: (ref: ExcerptRef) => ChatExcerpt | undefined,
  words: { readonly excerptTitle: string; readonly missing: string },
): string {
  const lines: string[] = [];
  for (const raw of text.replace(/\r\n?/gu, "\n").split("\n")) {
    const ref = excerptLine(raw.trimEnd());
    if (ref === null) {
      lines.push(withoutSondineLinks(raw));
      continue;
    }
    const result = excerpt(ref);
    const written =
      result?.found === true
        ? excerptDocument([{ title: ref.title, detail: result.detail }], words.excerptTitle)
        : null;
    lines.push(
      "",
      written === null
        ? `${ref.title ?? words.excerptTitle} · ${words.missing}`
        : written.trimEnd(),
      "",
    );
  }
  return `${lines
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim()}\n`;
}
