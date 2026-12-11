import {
  CLEANUP_PROMPT_VERSION,
  buildCleanupRequest,
  checkCleanup,
  cleanupDeadlineMs,
  cleanupInstructions,
  needsCleanup,
  readCleanup,
  type CleanupLevel,
} from "@sondine/core";
import type { DictationCleanupEngine, SondineDictationCleanup } from "@sondine/db";
import { EngineError, type TextEngine } from "@sondine/engines";

// The cleanup of a dictation before its paste (ADR 064): only when the text
// holds something to clean, by this Mac's Qwen3.5 4B or the user's Claude,
// within its deadline, and only an answer that passes the check; else what
// was said goes. The Mac's model loads at the key's press and goes 5 minutes
// after the last dictation; Claude's CLI starts at the press and waits for
// the text.

/** The Mac's model stays loaded this long after the last dictation, as the speech engine does. */
const KEEP_LOADED_MS = 5 * 60_000;

/**
 * This many of this Mac's cleanups in a row past their deadline, and Settings
 * says the light level is too slow here for now (ADR 064): each of them pasted
 * the raw text. One answer within its deadline clears it.
 */
export const MAC_TOO_SLOW_AFTER = 3;

/**
 * Longer than this, the text goes as it was said: no model writes it within
 * the 4 s the paste waits at most (the 4B writes about 33 tokens a second).
 */
export const CLEANUP_MAX_CHARS = 1_200;

export interface CleanupChoice {
  readonly level: CleanupLevel;
  readonly with: DictationCleanupEngine;
}

export interface CleanerDeps {
  /** This Mac's cleanup engine; null when its model is not installed or the build has no server. */
  readonly mac: () => TextEngine | null;
  /** The user's Claude, confined; null when it is off or its yes predates the dialog that names dictations. */
  readonly claude: () => TextEngine | null;
  /** The user's words and the People's names, written as they write them (ADR 046). */
  readonly terms: () => readonly string[];
  readonly now?: () => number;
  readonly log?: (event: string, fields: Record<string, string | number | boolean | null>) => void;
}

export interface CleanupResult {
  /** What goes: the answer when it passed, else the text as said. */
  readonly text: string;
  readonly outcome: SondineDictationCleanup;
  /** How long the paste waited for it, in ms; 0 when no model was asked. */
  readonly ms: number;
}

export class DictationCleaner {
  readonly #deps: CleanerDeps;
  readonly #now: () => number;
  #loaded: TextEngine | null = null;
  #unloadTimer: ReturnType<typeof setTimeout> | null = null;
  /** Claude's CLI started at a press, for the dictation `owner`. */
  #prepared: { readonly engine: TextEngine; readonly owner: string } | null = null;
  /** The Mac's model loading at a press and reading the instructions once: a cleanup waits for it. */
  #warming: Promise<void> | null = null;
  /** This Mac's cleanups in a row past their deadline; none is kept across launches. */
  #macLate = 0;

  constructor(deps: CleanerDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? performance.now.bind(performance);
  }

  /**
   * At the key's press: the Mac's model loads while the user speaks; Claude's
   * CLI starts, confined, with the instructions alone. Nothing of what is said
   * goes before the release.
   */
  prepare(choice: CleanupChoice, owner: string): void {
    if (choice.with === "mac") {
      const engine = this.#deps.mac();
      if (engine === null || this.#warming !== null) return;
      this.#keep(engine);
      if (engine.state() !== "absent") return;
      // Loaded, then asked one token with the instructions: the server keeps
      // their reading, so the first cleanup after a load costs what the next
      // ones do (measured: 1.3–1.6 s without, ADR 064).
      const warming = (async () => {
        await engine.load();
        await engine.generate({
          id: "cleanup-warm",
          ...cleanupInstructions(choice.level, this.#deps.terms()),
          user: JSON.stringify({ dictation: "" }),
          maxOutputTokens: 1,
        });
      })()
        .catch(() => undefined)
        .finally(() => {
          if (this.#warming === warming) this.#warming = null;
        });
      this.#warming = warming;
      return;
    }
    const engine = this.#deps.claude();
    if (engine?.prepare === undefined) return;
    this.#prepared = { engine, owner };
    engine.prepare(cleanupInstructions(choice.level, this.#deps.terms()));
  }

  /**
   * Dictation `owner` will not be cleaned (cancelled, forgotten, nothing
   * heard): the CLI started at its press goes unused. Another dictation's
   * stays; without an owner (the setting changed, core closes), any goes.
   */
  release(owner?: string): void {
    const prepared = this.#prepared;
    if (prepared === null || (owner !== undefined && prepared.owner !== owner)) return;
    this.#prepared = null;
    prepared.engine.release?.();
  }

  /**
   * The text to deliver for `text`, as said or cleaned. `owner`: the
   * dictation it is, whose CLI started at the press it takes. `local`: it
   * may not leave the Mac (said under a private zone's hold, or its end not
   * told by the helper, so not known to be outside one). `signal`: the
   * dictation was cancelled or forgotten meanwhile. Returns by the deadline
   * whatever the engine does.
   */
  async clean(
    choice: CleanupChoice,
    text: string,
    options: {
      readonly owner?: string;
      readonly local?: boolean;
      readonly signal?: AbortSignal;
    } = {},
  ): Promise<CleanupResult> {
    const raw = (outcome: SondineDictationCleanup, ms = 0): CleanupResult => ({
      text,
      outcome,
      ms,
    });
    if (!needsCleanup(choice.level, text) || text.length > CLEANUP_MAX_CHARS) {
      this.release(options.owner);
      this.#log("dictation.cleanup", {
        outcome: "skipped",
        long: text.length > CLEANUP_MAX_CHARS,
        level: choice.level,
        with: choice.with,
      });
      return raw("skipped");
    }
    const engine =
      choice.with === "mac"
        ? this.#deps.mac()
        : options.local === true
          ? null
          : this.#deps.claude();
    if (engine === null) {
      this.release(options.owner);
      this.#log("dictation.cleanup", {
        outcome: "unavailable",
        level: choice.level,
        with: choice.with,
      });
      return raw("unavailable");
    }
    if (choice.with === "mac") this.#keep(engine);
    // Claude's CLI started at this one's press: `generate` takes it, or ends it unused.
    const own = this.#prepared !== null && this.#prepared.owner === options.owner;
    if (own) this.#prepared = null;
    const terms = this.#deps.terms();
    const request = buildCleanupRequest(choice.level, text, terms);
    const deadlineMs = cleanupDeadlineMs(text);
    const started = this.#now();
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    options.signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), deadlineMs);
    try {
      // Still loading or reading the instructions from the press: within the same deadline.
      const warming = this.#warming;
      if (warming !== null) {
        await Promise.race([
          warming,
          new Promise<void>((resolve) =>
            controller.signal.addEventListener("abort", () => resolve(), { once: true }),
          ),
        ]);
      }
      if (controller.signal.aborted) throw new EngineError("cancelled", "the deadline came first");
      const answer = engine.generate(
        { id: `cleanup-${Math.round(started)}`, ...request },
        {
          signal: controller.signal,
          takePrepared: own,
          // Asked again just before the text is sent: before the deadline by the
          // clock (its timer may not have run yet), and still agreed to.
          ready: () =>
            !controller.signal.aborted &&
            this.#now() - started < deadlineMs &&
            (choice.with === "mac" || this.#deps.claude() !== null),
        },
      );
      // The deadline returns at once: an engine's teardown is not waited for.
      const late = new Promise<never>((_, reject) =>
        controller.signal.addEventListener(
          "abort",
          () => reject(new EngineError("cancelled", "the deadline came first")),
          { once: true },
        ),
      );
      answer.catch(() => undefined);
      late.catch(() => undefined);
      const result = await Promise.race([answer, late]);
      const ms = Math.round(this.#now() - started);
      const cleaned = result.stop === "complete" ? readCleanup(result.text) : null;
      const check =
        cleaned === null
          ? ({ ok: false, refusal: "unreadable" } as const)
          : checkCleanup(choice.level, text, cleaned, terms);
      this.#log("dictation.cleanup", {
        outcome: check.ok ? "done" : "refused",
        refusal: check.ok ? null : check.refusal,
        level: choice.level,
        with: choice.with,
        ms,
        changed: cleaned !== null && cleaned !== text,
        outputTokens: result.metrics.outputTokens,
        prompt: CLEANUP_PROMPT_VERSION,
      });
      // Answered within its deadline, kept or refused: fast enough on this Mac.
      if (choice.with === "mac") this.#macLate = 0;
      if (!check.ok || cleaned === null) return raw("refused", ms);
      return { text: cleaned, outcome: "done", ms };
    } catch (error) {
      const ms = Math.round(this.#now() - started);
      const cancelled = options.signal?.aborted === true;
      const late = !cancelled && controller.signal.aborted;
      if (late && choice.with === "mac") this.#macLate += 1;
      this.#log("dictation.cleanup", {
        outcome: late ? "deadline" : "failed",
        code: error instanceof EngineError ? (error.reason ?? error.code) : "internal",
        level: choice.level,
        with: choice.with,
        ms,
      });
      return raw(late ? "deadline" : "failed", ms);
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
    }
  }

  /** Whether this Mac missed its last `MAC_TOO_SLOW_AFTER` deadlines in a row. */
  macTooSlow(): boolean {
    return this.#macLate >= MAC_TOO_SLOW_AFTER;
  }

  /** The level or the engine changed, or core closes: the Mac's model and Claude's CLI go now. */
  unload(): void {
    this.release();
    if (this.#unloadTimer !== null) clearTimeout(this.#unloadTimer);
    this.#unloadTimer = null;
    const engine = this.#loaded;
    this.#loaded = null;
    if (engine !== null) void engine.unload().catch(() => undefined);
  }

  #keep(engine: TextEngine): void {
    if (this.#loaded !== null && this.#loaded !== engine)
      void this.#loaded.unload().catch(() => undefined);
    this.#loaded = engine;
    if (this.#unloadTimer !== null) clearTimeout(this.#unloadTimer);
    this.#unloadTimer = setTimeout(() => {
      this.#unloadTimer = null;
      // Still working: asked again after the same wait.
      if (engine.state() === "busy") {
        this.#keep(engine);
        return;
      }
      this.#loaded = null;
      this.#log("dictation.cleanup-unloaded", { idleMs: KEEP_LOADED_MS });
      void engine.unload().catch(() => undefined);
    }, KEEP_LOADED_MS);
    this.#unloadTimer.unref?.();
  }

  #log(event: string, fields: Record<string, string | number | boolean | null>): void {
    this.#deps.log?.(event, fields);
  }
}
