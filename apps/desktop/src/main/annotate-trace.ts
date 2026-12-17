import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { dirname } from "node:path";

// Annotating a call's local trace (ADR 065), `diagnostics/annotate.jsonl`:
// main's helper and its captures, one JSON line each, with its time. Events,
// counts, reasons and durations only: never a word heard, an app, a window or
// an image. It never leaves the Mac, and nothing reads it into the anonymous
// report (ADR 042); it is there for the user and a maintainer to read.

/** Past this, the file moves to `.1` and a new one starts. */
export const ANNOTATE_TRACE_ROTATE_BYTES = 512 * 1024;

export type AnnotateTraceFields = Readonly<Record<string, string | number | boolean | null>>;

export type AnnotateTrace = (event: string, fields?: AnnotateTraceFields) => void;

export function fileAnnotateTrace(path: string, now: () => number = Date.now): AnnotateTrace {
  return (event, fields = {}) => {
    try {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      try {
        if (statSync(path).size > ANNOTATE_TRACE_ROTATE_BYTES) renameSync(path, `${path}.1`);
      } catch {
        // No file yet.
      }
      appendFileSync(path, `${JSON.stringify({ at: now(), event, ...fields })}\n`, { mode: 0o600 });
    } catch {
      // The trace is best effort: annotating goes on without it.
    }
  };
}
