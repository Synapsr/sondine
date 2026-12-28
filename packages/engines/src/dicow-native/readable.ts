import { spawn } from "node:child_process";
import { constants, setPriority } from "node:os";
import { awakeTimeout } from "../awake-timer.ts";
import { EngineError, type AsrResult, type AsrSegment, type AsrToken } from "../contract.ts";
import {
  READABLE_MODEL_ARTIFACT,
  READABLE_VOCABULARY_ARTIFACT,
  type CatalogArtifact,
} from "../models/catalog.ts";
import type { InstalledArtifact } from "../models/store.ts";

// Capitals and punctuation over DiCoW's words on this Mac (ADR 067), once
// DiCoW is done: `sondine-readable` (native/Sources/SondineReadable) in
// « Sondine Readable.app », one process per request, its words in and the
// same words out. The words, their times and their voices never change; on
// any doubt the transcript keeps DiCoW's text, and the transcription never
// fails for it. The Cloud's worker does the same (`readable.py`, ADR 066),
// and its outcome reads the same in the run's `runtime`.

/**
 * What the run says of its text, after its runtime (`…, readable large`):
 * written by the large model; `failed`, DiCoW's text kept, why in
 * `readableReason`; `missing`, the model or its helper not on this Mac;
 * `skipped`, a language the model does not write, or no word.
 */
export type ReadableOutcome = "large" | "failed" | "missing" | "skipped";

/**
 * Why the marks were not written, in a closed list: `spawn` (no process),
 * `timeout`, `signal-N` and `exit-N` (the process died), `bad-answer` (not the
 * JSON expected), `words-changed` (the helper said `checked: false`, or a word
 * of its answer is not the one sent), `tokens-mismatch` (a segment's words
 * and timed words do not line up, so nothing is sent). Never a word of the text.
 */
export type ReadableReason =
  | "spawn"
  | "timeout"
  | `signal-${number}`
  | `exit-${number}`
  | "bad-answer"
  | "words-changed"
  | "tokens-mismatch";

/** The pattern every `ReadableReason` matches, as the Cloud's `readableReason`. */
export const READABLE_REASON =
  /^(?:spawn|timeout|signal-\d{1,3}|exit-\d{1,3}|bad-answer|words-changed|tokens-mismatch)$/u;

/** The two files, one artifact each (one pinned file is the catalog's unit). */
export const READABLE_ARTIFACTS: readonly CatalogArtifact[] = [
  READABLE_MODEL_ARTIFACT,
  READABLE_VOCABULARY_ARTIFACT,
];

/**
 * The languages `ReadableFormatter` writes (`bench/results/readable-languages-2026-12-22.md`);
 * another one comes back as it was, so no process is started for it.
 */
export const READABLE_LANGUAGES: ReadonlySet<string> = new Set(
  "bg de en es et fi fr hr hu id it kk ky lt lv mk nl pl pt ro ru sr uk".split(" "),
);

/** What the pass needs; null while one of them is not on this Mac. */
export interface ReadableFiles {
  /** Sondine Readable.app's `sondine-readable` (main's `readableExecutable()`). */
  readonly binary: string;
  readonly model: InstalledArtifact;
  readonly vocabulary: InstalledArtifact;
  /** Tests: arguments before `--size` (a Node script run by `process.execPath`). */
  readonly executableArgs?: readonly string[];
}

/** A segment's words, as `sondine-readable` takes them. */
interface ReadableSegment {
  readonly speaker: number;
  readonly start: number;
  readonly end: number;
  readonly words: readonly string[];
}

class ReadableFailure extends Error {
  readonly reason: ReadableReason;
  /** The process died on its own: worth one more try. */
  readonly died: boolean;
  constructor(reason: ReadableReason, died = false) {
    super(`readable: ${reason}`);
    this.reason = reason;
    this.died = died;
  }
}

const MARKS = new Set([".", ",", "?", "!", ";", ":", "…", "¿", "¡", '"', "«", "»"]);
const isDigit = (character: string | undefined) =>
  character !== undefined && /\p{N}/u.test(character);

/**
 * What must not change of a word: its letters and digits, whatever their case
 * (`ReadableFormatter.normalized`). A hyphen at its end joins it to the next
 * word (« peut- » « être »), and is no letter.
 */
export function normalizedWord(word: string): string {
  const characters = [...word];
  const text = characters
    .filter(
      (character, i) =>
        !MARKS.has(character) || (isDigit(characters[i - 1]) && isDigit(characters[i + 1])),
    )
    .join("")
    .replace(/\s+/gu, "")
    .toLowerCase();
  return text.endsWith("-") ? text.slice(0, -1) : text;
}

/** Whether the pass joined a word to the next: it ends with a hyphen it did not have. */
const glued = (before: string, after: string) => after.endsWith("-") && !before.endsWith("-");

const leadingSpace = (text: string) => /^\s*/u.exec(text)?.[0] ?? "";

/** A segment's words; its timed words when it has them, which must be the same. */
function wordsOf(segment: AsrSegment): string[] {
  const words = segment.text.trim() === "" ? [] : segment.text.trim().split(/\s+/u);
  if (segment.tokens.length === 0) return words;
  const timed = segment.tokens.map((token) => token.text.trim());
  if (timed.length !== words.length || timed.some((word, i) => word !== words[i])) {
    throw new ReadableFailure("tokens-mismatch");
  }
  return words;
}

/** The request `sondine-readable` reads: each segment's words, its voice and its times. */
export function readableRequest(result: AsrResult, language: string): string {
  const segments: ReadableSegment[] = result.segments.map((segment) => ({
    speaker: segment.speaker ?? 0,
    start: segment.startSec,
    end: segment.endSec,
    words: wordsOf(segment),
  }));
  return JSON.stringify({ language, segments });
}

/**
 * The result with the answer's words in place of DiCoW's: the same segments,
 * the same timed words, only each word's text changed, and each word checked
 * again here, as the helper's word is not taken on trust.
 */
export function withReadableWords(result: AsrResult, output: string): AsrResult {
  let answer: unknown;
  try {
    answer = JSON.parse(output);
  } catch {
    throw new ReadableFailure("bad-answer");
  }
  const { checked, segments } = (answer ?? {}) as { checked?: unknown; segments?: unknown };
  if (!Array.isArray(segments) || typeof checked !== "boolean") {
    throw new ReadableFailure("bad-answer");
  }
  if (!checked) throw new ReadableFailure("words-changed");
  if (segments.length !== result.segments.length) throw new ReadableFailure("bad-answer");
  const written = result.segments.map((segment, i): AsrSegment => {
    const words = (segments[i] as { words?: unknown } | null)?.words;
    if (!Array.isArray(words) || !words.every((word) => typeof word === "string")) {
      throw new ReadableFailure("bad-answer");
    }
    const before = wordsOf(segment);
    if (
      words.length !== before.length ||
      words.some((word, k) => normalizedWord(word) !== normalizedWord(before[k] ?? ""))
    ) {
      throw new ReadableFailure("words-changed");
    }
    // A word after a joining hyphen is glued to it: « peut-être », each word keeping its time.
    const afterHyphen = (k: number) => k > 0 && glued(before[k - 1] ?? "", words[k - 1] ?? "");
    return {
      ...segment,
      text:
        before.length === 0
          ? segment.text
          : leadingSpace(segment.text) +
            words.map((word, k) => (k === 0 || afterHyphen(k) ? word : ` ${word}`)).join(""),
      tokens: segment.tokens.map((token, k): AsrToken => ({
        ...token,
        text: (afterHyphen(k) ? "" : leadingSpace(token.text)) + (words[k] ?? ""),
      })),
    };
  });
  // The segments' texts made the whole text joined as they were; so they do again.
  const joiner = result.segments.map((segment) => segment.text).join("") === result.text ? "" : " ";
  return {
    ...result,
    segments: written,
    text: written.map((segment) => segment.text).join(joiner),
  };
}

export interface ReadableRunOptions {
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
  /** The process, while it runs: core samples its memory as the engine's. */
  readonly onPid?: (pid: number | undefined) => void;
}

/** How long one request's pass may take: half a minute, and 50 ms for each second of audio. */
export const readableTimeoutMs = (audioSec: number) => 30_000 + 50 * audioSec;

/** A process dead sooner than this is started once more (the Cloud's rule). */
export const READABLE_RETRY_MS = 5_000;

const cancelled = () => new EngineError("cancelled", "the request was cancelled");

/**
 * One `sondine-readable` process, at the lowest priority, its stdout once it
 * exits. Nothing of its stderr is read: the helper writes no text there, and
 * nothing it writes is logged.
 */
function runReadable(
  files: ReadableFiles,
  body: string,
  options: ReadableRunOptions,
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (options.signal.aborted) {
      reject(cancelled());
      return;
    }
    const child = spawn(
      files.binary,
      [
        ...(files.executableArgs ?? []),
        "--size",
        "large",
        "--model",
        files.model.path,
        "--vocabulary",
        files.vocabulary.path,
      ],
      { stdio: ["pipe", "pipe", "ignore"] },
    );
    if (child.pid !== undefined) {
      try {
        // After everything else on this Mac: the user's apps, capture, DiCoW's next request.
        setPriority(child.pid, constants.priority.PRIORITY_LOW);
      } catch {
        // Already gone: its exit says why.
      }
    }
    options.onPid?.(child.pid);
    const out: Buffer[] = [];
    let stopped: Error | null = null;
    const stop = (error: Error) => {
      stopped ??= error;
      child.kill("SIGKILL");
    };
    const deadline = awakeTimeout(() => stop(new ReadableFailure("timeout")), options.timeoutMs);
    const onAbort = () => stop(cancelled());
    options.signal.addEventListener("abort", onAbort, { once: true });
    let settled = false;
    const settle = () => {
      settled = true;
      deadline.clear();
      options.signal.removeEventListener("abort", onAbort);
      options.onPid?.(undefined);
    };
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.on("error", () => {
      if (child.pid !== undefined || settled) return;
      settle();
      reject(new ReadableFailure("spawn"));
    });
    child.on("close", (code, signal) => {
      if (settled) return;
      settle();
      if (stopped !== null) reject(stopped);
      else if (signal !== null) {
        reject(new ReadableFailure(`signal-${constants.signals[signal]}`, true));
      } else if (code !== 0) reject(new ReadableFailure(`exit-${code ?? 0}`, true));
      else resolve(Buffer.concat(out).toString("utf8"));
    });
    // A pipe closed early (the process failed) surfaces as its exit, above.
    child.stdin.on("error", () => undefined);
    child.stdin.end(body);
  });
}

export interface ReadableOptions {
  readonly files: ReadableFiles | null;
  /** The language DiCoW used for the request. */
  readonly language: string | undefined;
  readonly signal: AbortSignal;
  readonly onPid?: (pid: number | undefined) => void;
  /** Before the process starts: DiCoW's worker goes first, so the two never share memory. */
  readonly beforeRun?: () => Promise<void>;
  /** Tests: the retry's window, and the deadline (`readableTimeoutMs` of the audio by default). */
  readonly retryMs?: number;
  readonly timeoutMs?: number;
}

/** What the run records of its text: an outcome, and why when it failed or took two tries. */
function recorded(
  result: AsrResult,
  outcome: ReadableOutcome,
  reason: ReadableReason | null,
): AsrResult {
  const { provenance } = result;
  return {
    ...result,
    provenance: {
      ...provenance,
      runtime: `${provenance.runtime}, readable ${outcome}`,
      config: { ...provenance.config, ...(reason === null ? {} : { readableReason: reason }) },
    },
  };
}

/**
 * DiCoW's result with capitals and punctuation, or as it was, its outcome
 * recorded either way. Rejects only when the request is cancelled.
 */
export async function makeReadable(
  result: AsrResult,
  options: ReadableOptions,
): Promise<AsrResult> {
  const { files, language } = options;
  if (files === null) return recorded(result, "missing", null);
  if (
    language === undefined ||
    !READABLE_LANGUAGES.has(language) ||
    result.segments.every((segment) => segment.text.trim() === "")
  ) {
    return recorded(result, "skipped", null);
  }
  let body: string;
  try {
    body = readableRequest(result, language);
  } catch (error) {
    if (error instanceof ReadableFailure) return recorded(result, "failed", error.reason);
    throw error;
  }
  const timeoutMs = options.timeoutMs ?? readableTimeoutMs(result.metrics.audioMs / 1000);
  let first: ReadableReason | null = null;
  for (;;) {
    if (options.signal.aborted) throw cancelled();
    await options.beforeRun?.();
    const started = performance.now();
    try {
      const output = await runReadable(files, body, {
        timeoutMs,
        signal: options.signal,
        ...(options.onPid === undefined ? {} : { onPid: options.onPid }),
      });
      return recorded(withReadableWords(result, output), "large", first);
    } catch (error) {
      if (!(error instanceof ReadableFailure)) {
        if (error instanceof EngineError && error.code === "cancelled") throw error;
        return recorded(result, "failed", "bad-answer");
      }
      const soon = performance.now() - started < (options.retryMs ?? READABLE_RETRY_MS);
      if (first === null && error.died && soon && !options.signal.aborted) {
        first = error.reason;
        continue;
      }
      return recorded(result, "failed", error.reason);
    }
  }
}
