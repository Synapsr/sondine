import type { AsrResult, AsrSegment, AsrToken } from "./contract.ts";

// « ⁇ », what Parakeet Ultra writes for a mark its vocabulary does not have
// (SentencePiece's unknown piece): a guillemet, a parenthesis, a colon
// between two clauses, never a letter inside a word. One turn in 3,594 on
// SUMM-RE's meetings (bench/results/live-voices-2026-12-31.md, part 3), 24
// times in 600 FLEURS sentences (parakeet-ultra-2027-01-01.md). It never
// reaches a text: removed from the words, their timed pieces and the whole
// text, with the space it leaves:
// - at the start or the end, nothing is left of it;
// - before a mark that closes (`.`, `,`, `)`…) or after one that opens, nothing;
// - elsewhere, one space: the mark parted two words.
// A timed piece that held only it goes, and the next one starts with a space.

const UNKNOWN = "⁇";
const RUN = /\s*(?:⁇\s*)+/gu;
const CLOSES = /^[.,;:!?…)\]}»”]/u;
const OPENS = /[([{«“]$/u;

/** `text` without « ⁇ », and without the spaces it would leave. */
export function withoutUnknownMark(text: string): string {
  if (!text.includes(UNKNOWN)) return text;
  return text.replace(RUN, (run: string, at: number) => {
    const before = text.slice(0, at);
    const after = text.slice(at + run.length);
    if (before.trim() === "" || after.trim() === "") return "";
    return CLOSES.test(after) || OPENS.test(before) ? "" : " ";
  });
}

function tokensWithout(tokens: readonly AsrToken[]): AsrToken[] {
  const kept: AsrToken[] = [];
  let spaceOwed = false;
  for (const token of tokens) {
    const held = token.text.includes(UNKNOWN);
    const body = held ? withoutUnknownMark(token.text.trimStart()) : token.text;
    if (body.trim() === "") {
      spaceOwed = true;
      continue;
    }
    const spaced =
      (spaceOwed || (held && /^\s|^⁇/u.test(token.text))) &&
      !/^\s/u.test(body) &&
      !CLOSES.test(body);
    kept.push(
      spaced || body !== token.text ? { ...token, text: spaced ? ` ${body}` : body } : token,
    );
    spaceOwed = held && /⁇\s*$/u.test(token.text);
  }
  return kept;
}

function segmentWithout(segment: AsrSegment): AsrSegment | null {
  if (!segment.text.includes(UNKNOWN) && !segment.tokens.some((t) => t.text.includes(UNKNOWN))) {
    return segment;
  }
  const text = withoutUnknownMark(segment.text);
  const tokens = tokensWithout(segment.tokens);
  return text.trim() === "" && tokens.length === 0 ? null : { ...segment, text, tokens };
}

/** The result without « ⁇ »; the same object when it had none. */
export function withoutUnknownMarks(result: AsrResult): AsrResult {
  const held =
    result.text.includes(UNKNOWN) ||
    result.segments.some(
      (segment) =>
        segment.text.includes(UNKNOWN) ||
        segment.tokens.some((token) => token.text.includes(UNKNOWN)),
    );
  if (!held) return result;
  return {
    ...result,
    text: withoutUnknownMark(result.text),
    segments: result.segments.flatMap((segment) => segmentWithout(segment) ?? []),
  };
}
