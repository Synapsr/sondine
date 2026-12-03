import type { EngineError, SpeechWorkerExit } from "@sondine/engines";

// How the speech worker failed to load or died, for the operator's log
// (Téo, 2026-12-03: eight `load_failed` left nothing but their code). Only
// fixed words leave: the phase, the exit or signal, and a cause from a
// closed list matched in the worker's stderr. Never its own words, which
// may hold a path, a name or a session's id; never audio or text.

/** Causes a worker's stderr may show, the first that matches naming it. */
const CAUSES: readonly (readonly [cause: string, pattern: RegExp])[] = [
  ["memory", /out of memory|failed to allocate|cannot allocate|bad_alloc|\bENOMEM\b|\bOOM\b/iu],
  ["cuda", /\bcuda|\bcublas/iu],
  ["vulkan", /vulkan|\bvk::|\bVK_ERROR/iu],
  ["metal", /\bmetal\b/iu],
  ["gpu-lost", /device ?lost/iu],
  ["model", /failed to load model|error loading model|invalid magic|unknown model architecture/iu],
  ["segfault", /segmentation fault|\bSIGSEGV\b/iu],
  ["abort", /\baborted\b|\babort\(\)|GGML_ASSERT|assertion failed/iu],
];

/** The first known cause the text shows; null when none. */
export function causeOf(text: string): string | null {
  return CAUSES.find(([, pattern]) => pattern.test(text))?.[0] ?? null;
}

type Fields = Record<string, string | number>;

/**
 * A `load_failed` or `crashed` as log fields: `phase` (`start`, `load`,
 * `request`), `exit` (`exit 134`, `signal SIGKILL`), `cause`; null for
 * another code, whose message may quote what the model wrote.
 */
export function workerFailureFields(error: EngineError): Fields | null {
  if (error.code !== "load_failed" && error.code !== "crashed") return null;
  const message = error.message;
  const phase = /before ready/u.test(message)
    ? "load"
    : /during request/u.test(message)
      ? "request"
      : /could not start|cannot start/u.test(message)
        ? "start"
        : null;
  const exit = /\((exit (?:-?\d+|\?)|signal SIG[A-Z0-9]+)\)/u.exec(message)?.[1] ?? null;
  const cause = causeOf(message);
  return {
    ...(phase === null ? {} : { phase }),
    ...(exit === null ? {} : { exit }),
    ...(cause === null ? {} : { cause }),
  };
}

/** A worker that died unasked, as log fields; null for one the engine stopped. */
export function workerExitFields(exit: SpeechWorkerExit): Fields | null {
  if (exit.expected) return null;
  const cause = causeOf(exit.stderrTail);
  return {
    code: exit.code ?? -1,
    signal: exit.signal ?? "",
    during: exit.during,
    ...(cause === null ? {} : { cause }),
  };
}
