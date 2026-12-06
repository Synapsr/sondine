import { DICTATION_KEY_CATEGORIES, type DictationKeyTraceInput } from "@sondine/api";

// What `sondine-dictation` writes on stderr (ADR 056): `sondine-dictation:
// <category>` lines. Only a known category on a line of
// `KEY_LINE_MAX_BYTES` at most passes, never any other text; 60 a minute at
// most, what comes past that counted and said with the next line that
// passes. Core keeps them in its trace (`diagnostics/dictation-key.jsonl`).

/** The longest line read; a longer one is dropped whole, without being kept. */
export const KEY_LINE_MAX_BYTES = 64;
/** Lines passed per minute at most. */
export const KEY_LINES_PER_MINUTE = 60;

const PREFIX = "sondine-dictation: ";
const KNOWN: ReadonlySet<string> = new Set(DICTATION_KEY_CATEGORIES);

type Category = DictationKeyTraceInput["category"];
const isCategory = (value: string): value is Category => KNOWN.has(value);

export function dictationKeyLines(options: {
  readonly pass: (input: DictationKeyTraceInput) => void;
  readonly now: () => number;
}): { push(chunk: Buffer | string): void } {
  let line = "";
  /** The current line went past its bound: the rest of it is skipped. */
  let overlong = false;
  let dropped = 0;
  let passed: number[] = [];

  const take = (text: string) => {
    if (!text.startsWith(PREFIX)) return;
    const category = text.slice(PREFIX.length);
    if (!isCategory(category)) return;
    const at = options.now();
    passed = passed.filter((time) => at - time < 60_000);
    if (passed.length >= KEY_LINES_PER_MINUTE) {
      dropped += 1;
      return;
    }
    passed.push(at);
    options.pass({ category, dropped });
    dropped = 0;
  };

  return {
    push(chunk) {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      for (const char of text) {
        if (char === "\n") {
          if (!overlong) take(line);
          line = "";
          overlong = false;
        } else if (!overlong) {
          line += char;
          if (Buffer.byteLength(line) > KEY_LINE_MAX_BYTES) {
            line = "";
            overlong = true;
          }
        }
      }
    },
  };
}
