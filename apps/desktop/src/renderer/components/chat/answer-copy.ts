import type { ChatExcerpt } from "@sondine/api";
import { excerptDocument, excerptHtml, htmlText } from "../episode/transcript-export";
import {
  excerptLine,
  parseAnswer,
  type Block,
  type ExcerptRef,
  type Inline,
} from "./answer-markdown";

// An agent's whole answer as « Copier la réponse » copies it (ADR 027): its
// Markdown as the agent wrote it, each excerpt replaced by the words Sondine
// wrote for it (the same document as its card's « Copier »), one not found
// by its line, and every link into Sondine by its text alone: what is
// pasted elsewhere never holds a `sondine://` address. The same answer as
// HTML, from the blocks the window shows: what the agent wrote is escaped,
// only the elements the window shows pass, a link only to http or https.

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

/**
 * A link into Sondine by its text; a bare address of Sondine, dropped. The
 * HTML drops one in capitals too (`ignoreCase`); the text stays as it was.
 */
function withoutSondineLinks(line: string, { ignoreCase = false } = {}): string {
  const flags = ignoreCase ? "giu" : "gu";
  return (
    line
      .replace(new RegExp(String.raw`\[([^\]\n]*)\]\(\s*sondine:\/\/[^)\s]*\s*\)`, flags), "$1")
      // A bare address goes with the space before it; the punctuation after it stays.
      .replace(new RegExp(String.raw`\s?<?sondine:\/\/[^\s)>]*[^\s)>.,;:!?]>?`, flags), "")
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

const WEB_LINK = /^https?:\/\/\S+$/iu;

function inlineHtml(nodes: readonly Inline[]): string {
  return nodes
    .map((node) => {
      switch (node.kind) {
        case "text":
          return htmlText(node.text);
        case "strong":
          return `<strong>${inlineHtml(node.children)}</strong>`;
        case "em":
          return `<em>${inlineHtml(node.children)}</em>`;
        case "code":
          return `<code>${htmlText(node.text)}</code>`;
        case "episode":
          return inlineHtml(node.children);
        case "link":
          if (WEB_LINK.test(node.url)) {
            return `<a href="${htmlText(node.url)}">${inlineHtml(node.children)}</a>`;
          }
          // As the window shows it: the address beside its text, never followed.
          return /^\s*sondine:/iu.test(node.url)
            ? inlineHtml(node.children)
            : `${inlineHtml(node.children)} (${htmlText(node.url)})`;
      }
    })
    .join("");
}

function blockHtml(
  block: Block,
  excerpt: (ref: ExcerptRef) => ChatExcerpt | undefined,
  words: { readonly excerptTitle: string; readonly missing: string },
): string {
  switch (block.kind) {
    case "paragraph":
      return `<p>${block.lines.map(inlineHtml).join("<br>")}</p>`;
    case "list": {
      const tag = block.ordered ? "ol" : "ul";
      return `<${tag}>${block.items.map((item) => `<li>${inlineHtml(item)}</li>`).join("")}</${tag}>`;
    }
    case "rule":
      return "<hr>";
    case "excerpt":
      return block.passages
        .map((ref) => {
          const result = excerpt(ref);
          const written =
            result?.found === true
              ? excerptHtml([{ title: ref.title, detail: result.detail }], words.excerptTitle)
              : null;
          return (
            written?.trimEnd() ??
            `<p>${htmlText(`${ref.title ?? words.excerptTitle} · ${words.missing}`)}</p>`
          );
        })
        .join("\n");
  }
}

/** The answer as HTML: the same content as `answerDocument`, formatted. */
export function answerHtml(
  text: string,
  excerpt: (ref: ExcerptRef) => ChatExcerpt | undefined,
  words: { readonly excerptTitle: string; readonly missing: string },
): string {
  const lines = text
    .replace(/\r\n?/gu, "\n")
    .split("\n")
    .map((raw) =>
      excerptLine(raw.trimEnd()) === null ? withoutSondineLinks(raw, { ignoreCase: true }) : raw,
    );
  return `${parseAnswer(lines.join("\n"))
    .map((block) => blockHtml(block, excerpt, words))
    .join("\n")}\n`;
}
