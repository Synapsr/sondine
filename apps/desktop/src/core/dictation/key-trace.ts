import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { dirname } from "node:path";
import type { DictationKeyTraceInput } from "@sondine/api";
import { log } from "../log";

// The dictation key's trace (ADR 056): what `sondine-dictation` says of its
// key, one JSON line per category main passed (`{at, category}`), in the
// data directory's `diagnostics/`, kept when the installed app sends the
// helper's output nowhere. So a press that started nothing (`press-short`,
// `press-spoiled`) or a tap macOS turned off can be counted. Never a word
// typed or said. Main passes 60 lines a minute at most; what it dropped
// meanwhile is one `dropped` line with its count. Two files of
// `KEY_TRACE_ROTATE_BYTES` at most. Nothing of it goes into the anonymous
// report (ADR 042).

/** The trace rotates past this size, keeping the one before. */
export const KEY_TRACE_ROTATE_BYTES = 64 * 1024;

export interface KeyTrace {
  readonly record: (input: DictationKeyTraceInput) => void;
}

export function fileKeyTrace(path: string, now: () => number = Date.now): KeyTrace {
  let failed = false;
  return {
    record({ category, dropped }) {
      const at = now();
      const lines = [
        ...(dropped > 0 ? [JSON.stringify({ at, category: "dropped", count: dropped })] : []),
        JSON.stringify({ at, category }),
      ];
      try {
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
        try {
          if (statSync(path).size > KEY_TRACE_ROTATE_BYTES) renameSync(path, `${path}.1`);
        } catch {
          // No file yet.
        }
        appendFileSync(path, `${lines.join("\n")}\n`, { mode: 0o600 });
        failed = false;
      } catch (error) {
        // Said once per failing spell: the key goes on without its trace.
        if (!failed) {
          log.warn("dictation.key-trace-failed", {
            message: error instanceof Error ? error.message : String(error),
          });
        }
        failed = true;
      }
    },
  };
}
