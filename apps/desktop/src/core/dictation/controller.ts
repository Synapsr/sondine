import { randomUUID } from "node:crypto";
import { mkdirSync, openSync, readSync, closeSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type {
  DictationCancelReason,
  DictationCleanupStatus,
  DictationNative,
  DictationPermissionName,
  DictationSettings,
  DictationStatus,
} from "@sondine/api";
import type { Vocabulary } from "@sondine/core";
import type {
  SondineDictationCleanup,
  SondineDictationInput,
  SondineDictationMark,
  DictationSettings as StoredSettings,
} from "@sondine/db";
import { PARAKEET_ARTIFACT, type AsrEngine } from "@sondine/engines";
import type { DictationToMain } from "../../shared/core-messages";
import type { CleanupChoice, DictationCleaner } from "./cleaner";
import { guessLanguage } from "./language-guess";
import { dictationOutput } from "./output";
import { SAMPLE_RATE } from "./pieces";
import { DictationSession, type SessionDeps } from "./session";

// Sondine's own dictation in core (ADR 056). The key's process says when the
// user starts, stops or cancels (through main's client); the helper writes
// the microphone to a file and says how far; a session turns it into text
// while it is said; the text goes back to main to paste. A dictation made
// while Sondine listens is recorded, so its episode takes that text (ADR 020).
// One made during a pause is kept too, its audio the helper's file (amended
// 2026-12-10), and one cancelled after speech was heard is kept, marked.
// Before the paste, the text may be cleaned (ADR 064): what was said stays
// the transcript, what was pasted is kept beside it.

/** A text not kept (private, or not delivered yet) stays for « Recoller » this long. */
const LAST_IN_MEMORY_MS = 10 * 60_000;
/** « Transcrire »'s texts kept for « Copier », the newest. */
const TRANSCRIBED_KEPT = 100;
/** The engine stays loaded this long after the last dictation. */
const KEEP_LOADED_MS = 5 * 60_000;
/**
 * The helper's `dictation.stopped` is waited for this long after `stop`: it
 * alone knows where the file ends and whether a zone's hold came in its tail,
 * and while it runs it always answers (a stalled microphone ends the tail
 * after 1.5 s). A Mac under load made it late by 4.7 s (amended 2026-12-25):
 * late is waited for, never taken as silence. Past this, or when the helper
 * refuses the stop, the text is made from what the file holds.
 */
export const STOPPED_PATIENCE_MS = 30_000;
/**
 * From the helper's word, the text is waited for this long before the paste
 * is given up: the dictation then goes to Dictées, its text kept when it
 * comes. It grows with the audio (`ENGINE_PATIENCE_PER_AUDIO`), so a long
 * dictation on a slow model is pasted as before.
 */
export const ENGINE_PATIENCE_MS = 10_000;
/** Milliseconds of patience per millisecond of audio, beyond `ENGINE_PATIENCE_MS`. */
export const ENGINE_PATIENCE_PER_AUDIO = 0.25;

export interface DictationModelInfo {
  readonly artifactId: string;
  readonly runtime: "speech.cpp" | "transcribe.cpp";
  readonly available: boolean;
  readonly languages: readonly string[];
  readonly detectsLanguage: boolean;
  readonly waitMs: number;
  readonly highlight:
    | "hears-language"
    | "fewest-errors"
    | "writes-while-speaking"
    | "most-languages"
    | "lightest";
  /** Replaced by a newer model: listed only while it is the one chosen. */
  readonly retired: boolean;
}

/**
 * The helper has not answered a dictation's request in time, but is still
 * there: late, never taken for a refusal (amended 2026-12-25). A refusal or
 * the helper gone is any other error.
 */
export class HelperLate extends Error {
  override readonly name = "HelperLate";
}

export interface DictationHelper {
  start(id: string, path: string): Promise<void>;
  stop(id: string): Promise<void>;
  cancel(id: string): Promise<void>;
}

export interface ControllerDeps {
  readonly dataDir: string;
  readonly settings: () => StoredSettings;
  readonly saveSettings: (next: DictationSettings) => StoredSettings;
  readonly post: (message: DictationToMain) => void;
  readonly helper: DictationHelper;
  readonly engineFor: (model: string) => AsrEngine | null;
  readonly models: () => readonly DictationModelInfo[];
  readonly vocabulary: () => Vocabulary;
  /** The cleanup before the paste (ADR 064); none in tests that do not ask for it. */
  readonly cleaner?: DictationCleaner;
  /** Whether each cleanup engine can clean now, for Settings ▸ Dictée. */
  readonly cleanupStatus?: () => DictationCleanupStatus;
  readonly record: (input: SondineDictationInput) => void;
  /** What is kept of a dictation beyond its text: its span, cancelled, paused. */
  readonly mark: (mark: SondineDictationMark) => void;
  /** Whether listening is paused now: a dictation made then is kept; one a zone's hold made private is not. */
  readonly paused: () => boolean;
  /** Keeps a dictation made during a pause: its file becomes a run and an episode of its own. */
  readonly keepPaused: (input: PausedDictation) => void;
  /** Whether a recorded dictation's text is still kept: gone once the user deleted it. */
  readonly isKept: (uid: string) => boolean;
  /**
   * An episode's microphone audio, for « Refaire », or one dictation's part of
   * it (wall clock); null when it has none any more.
   */
  readonly episodeAudio: (
    episodeId: number,
    part?: { readonly fromMs: number; readonly toMs: number },
  ) => Int16Array | null;
  /** An episode's wall time, for a « Refaire » a deletion meanwhile must stop; null when it is gone. */
  readonly episodeSpan?: (
    episodeId: number,
  ) => { readonly fromMs: number; readonly toMs: number } | null;
  readonly now?: () => number;
  readonly log?: (event: string, fields: Record<string, string | number | boolean | null>) => void;
}

/** A dictation made during a pause, its audio the helper's file for it alone. */
export interface PausedDictation {
  readonly uid: string;
  readonly path: string;
  readonly samples: number;
  readonly startedWallMs: number;
  readonly cancelled: boolean;
}

interface Current {
  readonly id: string;
  readonly path: string;
  readonly settings: StoredSettings;
  readonly engine: AsrEngine;
  readonly session: DictationSession;
  readonly startedWallMs: number;
  /** Paused or held: nothing of it reaches the spool. */
  private: boolean;
  /** Private from its start because listening was paused: kept all the same, its audio its file. */
  paused: boolean;
  /** A private zone's hold kept the microphone at some point: nothing of it is kept, paused or not. */
  held: boolean;
  /** The microphone heard speech since it started, as the progress said. */
  heard: boolean;
  samples: number;
  /** What the capsule shows: each message carries both, or it would shrink and grow by turns. */
  level: number;
  text: string;
  stopped: boolean;
  /** Cancelled, or its time forgotten: its text, when it comes, goes nowhere. */
  dropped: boolean;
  /** When its recording ended; null while it records. */
  endedWallMs: number | null;
  stopTimer: ReturnType<typeof setTimeout> | null;
  /** Stops its cleanup when it is cancelled or forgotten meanwhile. */
  readonly cleaning: AbortController;
  /**
   * Ended by the helper's own word (`dictation.stopped`), which says whether a
   * zone's hold came: without it, its text never leaves the Mac.
   */
  told: boolean;
  /** Another key or a click came with the key alone: nothing heard then ends in silence. */
  spoiled: boolean;
  /** Its text came too late to paste: it went to Dictées, and is kept there when it comes. */
  late: boolean;
}

interface Delivered {
  readonly id: string;
  /** What was pasted: cleaned, or what was said. */
  readonly text: string;
  /** What was said: the engine's text with the Vocabulary, the transcript. */
  readonly said: string;
  /** What came of its cleanup; null when none was asked. */
  readonly cleanup: SondineDictationCleanup | null;
  readonly engineText: string;
  readonly model: string;
  readonly startedWallMs: number;
  readonly endedWallMs: number;
  /** Nothing of it is kept: a zone's hold made it private. */
  readonly private: boolean;
  /** Made during a pause: kept already, with its audio, at its end. */
  readonly paused: boolean;
  /** Its text went to the database: « Recoller » follows it there. */
  recorded: boolean;
  readonly deliveredAtMs: number;
}

export class DictationController {
  #current: Current | null = null;
  /** The dictation started last: one finished before it is never pasted after it began. */
  #lastStarted: string | null = null;
  #last: Delivered | null = null;
  /** Dictations stopped, their text still being made: still cancelled or forgotten. */
  readonly #finishing = new Set<Current>();
  /**
   * Released, waiting for the helper's `dictation.stopped`: no longer
   * `#current`, so the next press starts while the helper ends it (amended
   * 2026-12-25).
   */
  readonly #stopping = new Map<string, Current>();
  /** « Refaire » under way, by the time it reads: a deletion over it drops it, unsent and uncopied. */
  readonly #redoing = new Set<{
    readonly fromMs: number;
    readonly toMs: number;
    readonly stop: AbortController;
  }>();
  /**
   * What « Refaire » and « Transcrire » made, by episode and part, while core
   * runs: « Copier » reads it when the episode has no text of its own yet. A
   * deletion over its time takes it.
   */
  readonly #transcribed = new Map<
    string,
    {
      readonly episodeId: number;
      readonly fromMs: number;
      readonly toMs: number;
      readonly text: string;
    }
  >();
  /** Engines used beside the dictation's own (the language guess): let go with it. */
  readonly #aux = new Set<AsrEngine>();
  #native: DictationNative | null = null;
  #loaded: AsrEngine | null = null;
  #unloadTimer: ReturnType<typeof setTimeout> | null = null;
  readonly #deps: ControllerDeps;
  readonly #now: () => number;

  constructor(deps: ControllerDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
    // No dictation outlives the core that made it: what one left is gone (a
    // crash), a private one's audio included.
    rmSync(join(deps.dataDir, "run", "dictation"), { recursive: true, force: true });
  }

  /** A dictation is heard, or its text still being made: the queue's in-use engines wait (ADR 067). */
  active(): boolean {
    return this.#current !== null || this.#stopping.size > 0 || this.#finishing.size > 0;
  }

  /** The dictation recording or released under this id, waiting for the helper's end. */
  #recordingOrStopping(id: string): Current | null {
    const current = this.#current;
    if (current?.id === id) return current;
    return this.#stopping.get(id) ?? null;
  }

  status(): DictationStatus {
    const settings = this.#deps.settings();
    return {
      settings: toApi(settings),
      // A retired model only for whoever still dictates with it.
      models: this.#deps
        .models()
        .filter((model) => !model.retired || model.artifactId === settings.model)
        .map(({ retired: _retired, ...model }) => ({ ...model, languages: [...model.languages] })),
      native: this.#native,
      // Read by the service, while Fn is a shortcut (`withFnKey`).
      fnKey: null,
      hasLast: this.#lastKept() !== null,
      cleanup: this.#deps.cleanupStatus?.() ?? {
        mac: "unavailable",
        macTooSlow: false,
        macModel: "none",
        claude: "consent",
      },
    };
  }

  /** Tells main what to run with: at core's start, and after each change. */
  announce(): void {
    const settings = this.#deps.settings();
    this.#deps.post({
      kind: "config",
      enabled: settings.enabled,
      shortcuts: settings.shortcuts.map(copyShortcut),
      mode: settings.mode,
      sounds: settings.sounds,
      escapeHoldMs: settings.escapeHoldMs,
      pasteLast:
        settings.pasteLast === null
          ? null
          : { ...settings.pasteLast, modifiers: [...settings.pasteLast.modifiers] },
    });
  }

  setSettings(next: DictationSettings): DictationStatus {
    const before = this.#deps.settings();
    const saved = this.#deps.saveSettings(next);
    if (!saved.enabled && this.#current !== null) void this.cancel(this.#current.id);
    if (saved.model !== before.model || !saved.enabled) this.#unloadNow();
    // Another level or engine: the Mac's model and a CLI started for the last go now.
    if (
      saved.cleanup !== before.cleanup ||
      saved.cleanupWith !== before.cleanupWith ||
      !saved.enabled
    ) {
      this.#deps.cleaner?.unload();
    }
    this.announce();
    return this.status();
  }

  requestPermission(which: DictationPermissionName): DictationStatus {
    this.#deps.post({ kind: "permission", which });
    return this.status();
  }

  native(native: DictationNative | null): void {
    this.#native = native;
  }

  async start(id: string): Promise<void> {
    const settings = this.#deps.settings();
    if (!settings.enabled) return;
    // One still recording (its release never came): refused, and the capsule
    // the key's helper opened for this one closes, so it never waits.
    if (this.#current !== null) {
      this.#log("dictation.busy", {});
      this.#deps.post({ kind: "indicator", id, phase: "hidden" });
      return;
    }
    const engine = this.#deps.engineFor(settings.model);
    if (engine === null) {
      this.#deps.post({ kind: "flash", id, flash: "no-model" });
      return;
    }
    const dir = join(this.#deps.dataDir, "run", "dictation");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, `${id}.pcm`);
    const session = new DictationSession(id, {
      engine,
      language: this.#language(settings.model, settings.language),
      ...this.#guesser(settings.model, settings.language),
      read: async (from, to) => readSamples(path, from, to),
      // Its pass starts at the release on Parakeet, the engine measured for it (ADR 056).
      early: settings.model === PARAKEET_ARTIFACT.artifactId,
      onLive: (text) => {
        const live = this.#current;
        if (live?.id === id && !live.stopped) {
          live.text = text;
          this.#postRecording(live);
        }
      },
      now: this.#now,
    });
    const current: Current = {
      id,
      path,
      settings,
      engine,
      session,
      startedWallMs: this.#now(),
      private: false,
      paused: false,
      held: false,
      heard: false,
      samples: 0,
      level: 0,
      text: "",
      stopped: false,
      dropped: false,
      endedWallMs: null,
      stopTimer: null,
      cleaning: new AbortController(),
      told: false,
      spoiled: false,
      late: false,
    };
    this.#current = current;
    this.#lastStarted = id;
    this.#keep(engine);
    // The cleanup's model loads, or Claude's CLI starts, while the user speaks (ADR 064).
    const choice = cleanupOf(settings);
    if (choice !== null) this.#deps.cleaner?.prepare(choice, id);
    this.#deps.post({ kind: "indicator", id, phase: "recording", level: 0 });
    // Loaded while the user speaks.
    if (engine.state() === "absent") void engine.load().catch(() => undefined);
    try {
      await this.#deps.helper.start(id, path);
    } catch (error) {
      // Late is waited for: its `dictation.started` comes, or its stop ends it from the file.
      if (error instanceof HelperLate) {
        this.#log("dictation.start-late", {});
        return;
      }
      if (this.#current !== current) return;
      this.#current = null;
      rmSync(path, { force: true });
      this.#deps.cleaner?.release(id);
      // The helper's `permission.denied`: no microphone access.
      const noMicrophone =
        error instanceof Error && /permission\.denied|micro/iu.test(error.message);
      this.#log("dictation.start-failed", { noMicrophone });
      this.#deps.post({ kind: "indicator", id, phase: "hidden" });
      this.#deps.post({ kind: "flash", id, flash: noMicrophone ? "no-microphone" : "error" });
    }
  }

  /** The helper started writing: whether it is private (a pause or a hold). */
  started(id: string, isPrivate: boolean, held = false): void {
    const current = this.#recordingOrStopping(id);
    if (current !== null) {
      current.private ||= isPrivate;
      current.held ||= held;
      // A pause, not a zone's hold: kept all the same (Téo, 2026-12-10).
      current.paused = isPrivate && !current.held && this.#deps.paused();
      return;
    }
    // One this core never asked for (a core that died, a snapshot replayed):
    // nobody would end it, so it ends now, its file with it.
    this.#log("dictation.unknown", {});
    void this.#deps.helper.cancel(id).catch(() => undefined);
    rmSync(join(this.#deps.dataDir, "run", "dictation", `${id}.pcm`), { force: true });
  }

  /**
   * `isPrivate`: a pause or a hold began during it; private for good from then (ADR 056).
   * `speech`: the helper's energy gate is open now. `held`: a zone's hold
   * kept the microphone at some point since it began; nothing of it is kept.
   */
  progress(
    id: string,
    samples: number,
    level: number,
    isPrivate = false,
    speech = false,
    held = false,
  ): void {
    const current = this.#recordingOrStopping(id);
    if (current === null) return;
    current.held ||= held;
    if (current.stopped) return;
    current.private ||= isPrivate;
    current.heard ||= speech;
    current.samples = samples;
    current.session.progress(samples);
    current.level = Math.max(0, Math.min(1, level));
    this.#postRecording(current);
  }

  #postRecording(current: Current): void {
    this.#deps.post({
      kind: "indicator",
      id: current.id,
      phase: "recording",
      level: current.level,
      ...(current.text === "" ? {} : { text: current.text }),
    });
  }

  /**
   * The key came up. `spoiled`: another key or a click came with the key
   * alone: still a stop (only ⎋ held cancels), but one in which the helper
   * heard nothing ends in silence.
   */
  async stop(id: string, spoiled = false): Promise<void> {
    const current = this.#current;
    if (current?.id !== id || current.stopped) return;
    current.stopped = true;
    current.spoiled = spoiled;
    this.#current = null;
    this.#stopping.set(id, current);
    // The pass starts on what was said while the helper records its tail.
    current.session.release();
    this.#deps.post({ kind: "indicator", id, phase: "transcribing" });
    // A late helper is waited for; only one that never answers leaves the file to say.
    current.stopTimer = setTimeout(() => this.#endWithoutHelper(current), STOPPED_PATIENCE_MS);
    try {
      await this.#deps.helper.stop(id);
    } catch (error) {
      // Late: its `dictation.stopped` is still waited for. Refused, or the helper gone: now.
      if (error instanceof HelperLate) this.#log("dictation.stop-late", {});
      else this.#endWithoutHelper(current);
    }
  }

  /**
   * The helper went away: what it was ending will never be said, so each
   * released dictation is made from its file now, not after the patience.
   */
  helperGone(): void {
    for (const current of this.#stopping.values()) this.#endWithoutHelper(current);
  }

  /**
   * The helper refused the stop or never said it ended: the text is made from
   * what its file holds, never from the last progress (which a late helper
   * leaves short, or at 0), and stays on this Mac.
   */
  #endWithoutHelper(current: Current): void {
    if (this.#stopping.get(current.id) !== current) return;
    this.#log("dictation.helper-silent", { samples: current.samples });
    void this.stopped(current.id, fileSamples(current.path), true, "stop", false, false, false);
  }

  async stopped(
    id: string,
    samples: number,
    speechHeard: boolean,
    reason: string,
    isPrivate = false,
    held = false,
    /** From the helper itself; false when core ends it on its own, its privacy then unknown. */
    told = true,
  ): Promise<void> {
    const current = this.#recordingOrStopping(id);
    if (current === null) return;
    if (this.#current === current) this.#current = null;
    this.#stopping.delete(id);
    current.told = told;
    current.private ||= isPrivate;
    current.held ||= held;
    current.samples = samples;
    current.endedWallMs = this.#now();
    if (current.stopTimer !== null) clearTimeout(current.stopTimer);
    current.stopped = true;
    const done = () => rmSync(current.path, { force: true });
    if (reason === "no-microphone" || reason === "error") {
      current.session.cancel();
      this.#deps.cleaner?.release(id);
      done();
      this.#deps.post({ kind: "indicator", id, phase: "hidden" });
      this.#deps.post({ kind: "flash", id, flash: reason === "error" ? "error" : "no-microphone" });
      return;
    }
    if (reason === "cancel") {
      current.session.cancel();
      this.#deps.cleaner?.release(id);
      done();
      this.#deps.post({ kind: "indicator", id, phase: "hidden" });
      return;
    }
    if (!speechHeard || samples === 0) {
      this.#log("dictation.nothing-heard", {
        samples,
        speechHeard,
        spoiled: current.spoiled,
        ...levelsOf(current.path, samples),
      });
      current.session.cancel();
      this.#deps.cleaner?.release(id);
      done();
      this.#nothingHeard(current);
      return;
    }
    this.#finishing.add(current);
    // Past its patience, the paste is given up and the dictation goes to Dictées.
    const patience = setTimeout(
      () => this.#tooLate(current),
      ENGINE_PATIENCE_MS + ((samples * 1000) / SAMPLE_RATE) * ENGINE_PATIENCE_PER_AUDIO,
    );
    patience.unref?.();
    try {
      const result = await current.session.finish(samples);
      clearTimeout(patience);
      // Cancelled (⎋, its helper gone) or its time forgotten meanwhile: nothing goes out.
      if (current.dropped) {
        this.#deps.post({ kind: "indicator", id, phase: "hidden" });
        return;
      }
      const text = dictationOutput(result.text, this.#deps.vocabulary());
      // During a pause, never a zone's hold: kept with its own file.
      const paused = current.private && current.paused && !current.held;
      this.#log("dictation.done", {
        model: current.settings.model,
        audioMs: result.audioMs,
        releaseToTextMs: result.releaseToTextMs,
        early: result.early,
        pieces: result.pieces,
        reason,
        private: current.private,
        paused,
        empty: text === "",
      });
      // Made during a pause: kept now, its audio with it, before its file goes.
      if (paused) this.#keepPaused(current, result.text, text, false);
      if (current.late) {
        this.#keepLate(current, result.text, text, paused);
        return;
      }
      if (text === "") {
        this.#deps.cleaner?.release(id);
        this.#nothingHeard(current);
        return;
      }
      // The cleanup, when asked (ADR 064): the capsule says so while the paste waits.
      const choice = cleanupOf(current.settings);
      let pasted = text;
      let cleanup: SondineDictationCleanup | null = null;
      if (choice !== null && this.#deps.cleaner !== undefined) {
        this.#deps.post({ kind: "indicator", id, phase: "cleaning" });
        const cleaned = await this.#deps.cleaner.clean(choice, text, {
          owner: id,
          // Never off the Mac under a zone's hold, nor when the helper did not say it ended.
          local: current.held || !current.told,
          signal: current.cleaning.signal,
        });
        if (current.dropped) {
          this.#deps.post({ kind: "indicator", id, phase: "hidden" });
          return;
        }
        pasted = cleaned.text;
        cleanup = cleaned.outcome;
        this.#log("dictation.cleaned", {
          outcome: cleaned.outcome,
          cleanupMs: cleaned.ms,
          releaseToPasteMs: result.releaseToTextMs + cleaned.ms,
        });
      }
      // Another dictation started meanwhile: the capsule and the cursor are its own.
      const overtaken = this.#lastStarted !== id;
      if (!overtaken) this.#deps.post({ kind: "indicator", id, phase: "hidden" });
      this.#last = {
        id,
        text: pasted,
        said: text,
        cleanup,
        engineText: result.text,
        model: current.settings.model,
        startedWallMs: current.startedWallMs,
        endedWallMs: current.endedWallMs ?? this.#now(),
        private: current.private && !paused,
        paused,
        recorded: paused && text !== "",
        deliveredAtMs: this.#now(),
      };
      if (overtaken) {
        // Never pasted where the user moved on: kept, and « Recoller » gives it.
        this.#log("dictation.overtaken", { cleanup });
        this.delivered(id, "none", null);
        return;
      }
      this.#deps.post({ kind: "deliver", id, text: pasted, output: current.settings.output });
      // The longest dictation reached: what was said went, and the capsule says why.
      if (reason === "limit") this.#deps.post({ kind: "flash", id, flash: "limit" });
      // A cleanup asked for that gave nothing in time, or was refused: what was said went.
      else if (cleanup !== null && cleanup !== "done" && cleanup !== "skipped") {
        this.#deps.post({ kind: "flash", id, flash: "raw" });
      }
    } catch (error) {
      clearTimeout(patience);
      if (current.dropped) return;
      // Kept in Dictées with its audio, so « Transcrire » gives its text.
      const kept = this.#keepable(current);
      this.#log("dictation.failed", {
        model: current.settings.model,
        code: error instanceof Error ? error.name : "error",
        kept,
      });
      if (kept) this.#keepWithoutText(current);
      if (current.late) return;
      this.#deps.post({ kind: "indicator", id, phase: "hidden" });
      this.#deps.post({ kind: "flash", id, flash: kept ? "kept" : "error" });
    } finally {
      this.#finishing.delete(current);
      done();
      this.#keep(current.engine);
    }
  }

  /** Nothing to paste: said, unless another key came with the key alone (Fn+←, ⌥-click). */
  #nothingHeard(current: Current): void {
    this.#deps.post({ kind: "indicator", id: current.id, phase: "hidden" });
    if (!current.spoiled)
      this.#deps.post({ kind: "flash", id: current.id, flash: "nothing-heard" });
  }

  /** Whether a dictation may be kept: never under a zone's hold, during a pause with its own audio. */
  #keepable(current: Current): boolean {
    return !current.held && (!current.private || current.paused);
  }

  /**
   * Its text did not come within its patience: the paste is given up, the
   * capsule says it is in Dictées, and the text is kept when it comes. Under
   * a zone's hold nothing can be kept: the capsule waits, as before.
   */
  #tooLate(current: Current): void {
    if (current.dropped || !this.#finishing.has(current) || !this.#keepable(current)) return;
    current.late = true;
    this.#deps.cleaner?.release(current.id);
    this.#log("dictation.late", { model: current.settings.model });
    // Its row now, so Dictées shows it while its text is made.
    if (!current.paused) this.#markKept(current, false);
    if (this.#lastStarted === current.id) {
      this.#deps.post({ kind: "indicator", id: current.id, phase: "hidden" });
      this.#deps.post({ kind: "flash", id: current.id, flash: "kept" });
    }
  }

  /** The text of a dictation gone to Dictées: kept, never pasted; « Recoller » gives it. */
  #keepLate(current: Current, engineText: string, text: string, paused: boolean): void {
    this.#deps.cleaner?.release(current.id);
    if (text === "") return;
    if (!paused) this.#recordKept(current, engineText, text);
    this.#last = {
      id: current.id,
      text,
      said: text,
      cleanup: null,
      engineText,
      model: current.settings.model,
      startedWallMs: current.startedWallMs,
      endedWallMs: current.endedWallMs ?? this.#now(),
      private: false,
      paused,
      recorded: true,
      deliveredAtMs: this.#now(),
    };
  }

  /** A dictation whose engine failed: its audio and its row, no text. */
  #keepWithoutText(current: Current): void {
    if (current.paused) this.#keepPaused(current, "", "", false);
    else if (!current.late) this.#markKept(current, false);
  }

  #markKept(current: Current, cancelled: boolean): void {
    this.#deps.mark({
      uid: current.id,
      startedWallMs: current.startedWallMs,
      endedWallMs: current.endedWallMs ?? this.#now(),
      cancelled,
      paused: false,
      appBundleId: null,
    });
  }

  /**
   * `reason`, from the key's helper: ⎋ held, a tap, or the helper gone. One
   * the user cancelled with ⎋ after speech was heard is kept, marked
   * cancelled, its text made as for any dictation and never pasted; one
   * cancelled for a deletion, the switch or core closing is not.
   */
  async cancel(id: string, reason?: DictationCancelReason): Promise<void> {
    const finishing = [...this.#finishing].find((entry) => entry.id === id);
    if (finishing !== undefined) {
      // Its text is being made or cleaned: dropped when it comes, and nothing is pasted.
      finishing.dropped = true;
      finishing.session.cancel();
      finishing.cleaning.abort();
      this.#deps.cleaner?.release(id);
      this.#deps.post({ kind: "indicator", id, phase: "hidden" });
      return;
    }
    const current = this.#recordingOrStopping(id);
    if (current === null) return;
    if (this.#current === current) this.#current = null;
    this.#stopping.delete(id);
    if (current.stopTimer !== null) clearTimeout(current.stopTimer);
    current.endedWallMs ??= this.#now();
    const kept = reason === "escape" && current.heard && this.#keepable(current);
    current.dropped = !kept;
    if (!kept) current.session.cancel();
    // Never pasted, so never cleaned: Claude's CLI started at the press goes unused.
    this.#deps.cleaner?.release(id);
    // Before any wait: a range forgotten meanwhile finds it there, and drops it.
    if (kept) this.#finishing.add(current);
    // Its engine goes after the usual wait, as after a dictation.
    this.#keep(current.engine);
    this.#log("dictation.cancelled", {
      reason: reason ?? null,
      ms: this.#now() - current.startedWallMs,
      heard: current.heard,
      private: current.private,
      paused: current.paused,
      kept,
    });
    this.#deps.post({ kind: "indicator", id, phase: "hidden" });
    try {
      await this.#deps.helper.cancel(id);
    } catch {
      // The file goes either way.
    }
    if (kept) await this.#keepCancelled(current);
    rmSync(current.path, { force: true });
  }

  /**
   * A cancelled dictation in which speech was heard: its text made from what
   * came, kept with its mark, never pasted. A deletion meanwhile drops it.
   */
  async #keepCancelled(current: Current): Promise<void> {
    try {
      if (current.dropped) return;
      current.session.release();
      const result = await current.session.finish(current.samples);
      if (current.dropped) return;
      const text = dictationOutput(result.text, this.#deps.vocabulary());
      if (current.paused) {
        this.#keepPaused(current, result.text, text, true);
      } else if (text !== "") {
        this.#recordKept(current, result.text, text);
        this.#markKept(current, true);
      }
    } catch (error) {
      if (!current.dropped) {
        this.#log("dictation.failed", {
          model: current.settings.model,
          code: error instanceof Error ? error.name : "error",
          cancelled: true,
        });
      }
    } finally {
      this.#finishing.delete(current);
    }
  }

  /**
   * Keeps a dictation made during a pause before its file goes: its text (none
   * when nothing was written) and its audio, a run and an episode of its own.
   */
  #keepPaused(current: Current, engineText: string, text: string, cancelled: boolean): void {
    try {
      if (text !== "") this.#recordKept(current, engineText, text);
      this.#deps.keepPaused({
        uid: current.id,
        path: current.path,
        samples: current.samples,
        startedWallMs: current.startedWallMs,
        cancelled,
      });
    } catch (error) {
      this.#log("dictation.keep-failed", {
        code: error instanceof Error ? error.name : "error",
      });
    }
  }

  /** Its text kept before any delivery: its episode may be transcribed at once. */
  #recordKept(current: Current, engineText: string, text: string): void {
    this.#deps.record({
      uid: current.id,
      startedWallMs: current.startedWallMs,
      endedWallMs: current.endedWallMs ?? this.#now(),
      engineText,
      text,
      model: current.settings.model,
      appBundleId: null,
      outcome: "none",
    });
  }

  delivered(
    id: string,
    outcome: "pasted" | "copied" | "secure-input" | "refused" | "none",
    appBundleId: string | null,
  ): void {
    const last = this.#last;
    if (last?.id !== id) return;
    // Under a zone's hold nothing is kept (ADR 056); during a pause, it is (2026-12-10).
    if (last.private) return;
    last.recorded = true;
    // Where it went; during a pause, its mark was made at its end, and this adds the app.
    this.#deps.mark({
      uid: last.id,
      startedWallMs: last.startedWallMs,
      endedWallMs: last.endedWallMs,
      cancelled: false,
      paused: last.paused,
      appBundleId,
      pastedText: last.text === last.said ? null : last.text,
    });
    this.#deps.record({
      uid: last.id,
      startedWallMs: last.startedWallMs,
      endedWallMs: last.endedWallMs,
      engineText: last.engineText,
      // The transcript is what was said; what was pasted is kept beside it.
      text: last.said,
      pastedText: last.text === last.said ? null : last.text,
      cleanup: last.cleanup,
      model: last.model,
      appBundleId,
      outcome: outcome === "secure-input" ? "secure_input" : outcome,
    });
  }

  pasteLast(): { text: string | null } {
    const last = this.#lastKept();
    if (last === null) return { text: null };
    this.#deps.post({
      kind: "deliver",
      id: randomUUID(),
      text: last.text,
      output: this.#deps.settings().output,
    });
    return { text: last.text };
  }

  async redo(
    episodeId: number,
    model: string | undefined,
    part?: { readonly fromMs: number; readonly toMs: number },
  ): Promise<{ text: string | null }> {
    const settings = this.#deps.settings();
    const chosen = model ?? settings.model;
    const engine = this.#deps.engineFor(chosen);
    if (engine === null) return { text: null };
    // Its time, so a deletion over it stops it until it is copied (ADR 064:
    // nothing of it then goes to Claude); an episode gone gives nothing.
    const span = part ?? this.#deps.episodeSpan?.(episodeId);
    if (span === null) return { text: null };
    const audio = this.#deps.episodeAudio(episodeId, part);
    if (audio === null || audio.length === 0) return { text: null };
    const entry = {
      fromMs: span?.fromMs ?? -Infinity,
      toMs: span?.toMs ?? Infinity,
      stop: new AbortController(),
    };
    this.#redoing.add(entry);
    try {
      const result = await this.#redo(episodeId, chosen, engine, audio, entry.stop.signal);
      if (result.text !== null) {
        const key = transcribedKey(episodeId, part);
        this.#transcribed.delete(key);
        this.#transcribed.set(key, {
          episodeId,
          fromMs: entry.fromMs,
          toMs: entry.toMs,
          text: result.text,
        });
        for (const old of this.#transcribed.keys()) {
          if (this.#transcribed.size <= TRANSCRIBED_KEPT) break;
          this.#transcribed.delete(old);
        }
      }
      return result;
    } finally {
      this.#redoing.delete(entry);
    }
  }

  /**
   * The text « Transcrire » made for an episode, or one dictation of it; null
   * when none was made, or once its time or its episode was deleted.
   */
  transcribed(
    episodeId: number,
    part?: { readonly fromMs: number; readonly toMs: number },
  ): string | null {
    const key = transcribedKey(episodeId, part);
    const entry = this.#transcribed.get(key);
    if (entry === undefined) return null;
    if (this.#deps.episodeSpan?.(episodeId) === null) {
      this.#transcribed.delete(key);
      return null;
    }
    return entry.text;
  }

  async #redo(
    episodeId: number,
    chosen: string,
    engine: AsrEngine,
    audio: Int16Array,
    stopped: AbortSignal,
  ): Promise<{ text: string | null }> {
    const settings = this.#deps.settings();
    this.#keep(engine);
    const session = new DictationSession(`redo-${episodeId}-${randomUUID()}`, {
      engine,
      language: this.#language(chosen, settings.language),
      ...this.#guesser(chosen, settings.language),
      read: async (from, to) => audio.slice(from, to),
      onLive: () => undefined,
      now: this.#now,
    });
    const result = await session.finish(audio.length);
    const text = dictationOutput(result.text, this.#deps.vocabulary());
    this.#log("dictation.redone", {
      model: chosen,
      audioMs: Math.round((audio.length * 1000) / SAMPLE_RATE),
      ms: result.releaseToTextMs,
    });
    // Its episode deleted meanwhile, by any way (a range takes whole episodes): nothing goes.
    const gone = () => stopped.aborted || this.#deps.episodeSpan?.(episodeId) === null;
    if (text === "" || gone()) return { text: null };
    // Cleaned at the current level, as a dictation is now (ADR 064).
    const choice = cleanupOf(settings);
    const cleaner = this.#deps.cleaner;
    const out =
      choice === null || cleaner === undefined
        ? text
        : (await cleaner.clean(choice, text, { signal: stopped })).text;
    if (gone()) return { text: null };
    this.#deps.post({ kind: "deliver", id: randomUUID(), text: out, output: "copy" });
    return { text: out };
  }

  /**
   * The last text, while it may be pasted again: one kept follows its row
   * (deleted with its episode, a passage, a range, or after a day); a private
   * one stays in memory only, 10 minutes at most.
   */
  #lastKept(): Delivered | null {
    const last = this.#last;
    if (last === null) return null;
    const kept = last.recorded
      ? this.#deps.isKept(last.id)
      : this.#now() - last.deliveredAtMs < LAST_IN_MEMORY_MS;
    if (!kept) this.#last = null;
    return kept ? last : null;
  }

  /**
   * What the user deleted over `[fromMs, toMs)`: the last text goes too if it
   * was said there, and a dictation recording or being transcribed then is
   * dropped, so its text reaches neither the database nor « Recoller ».
   */
  forget(fromMs: number, toMs: number): void {
    const last = this.#last;
    if (last !== null && last.endedWallMs >= fromMs && last.startedWallMs < toMs) this.#last = null;
    // Its own time: from its start to its recording's end, or now while it records.
    const said = (entry: Current) =>
      (entry.endedWallMs ?? this.#now()) >= fromMs && entry.startedWallMs < toMs;
    for (const entry of this.#finishing) {
      if (said(entry)) void this.cancel(entry.id);
    }
    const current = this.#current;
    if (current !== null && said(current)) void this.cancel(current.id);
    for (const entry of this.#stopping.values()) {
      if (said(entry)) void this.cancel(entry.id);
    }
    for (const redo of this.#redoing) {
      if (redo.toMs >= fromMs && redo.fromMs < toMs) redo.stop.abort();
    }
    for (const [key, entry] of this.#transcribed) {
      if (entry.toMs >= fromMs && entry.fromMs < toMs) this.#transcribed.delete(key);
    }
  }

  /** Stops whatever goes on and lets the engine go: core is closing. */
  async close(): Promise<void> {
    const current = this.#current;
    if (current !== null) await this.cancel(current.id);
    for (const entry of this.#stopping.values()) await this.cancel(entry.id);
    // Core is closing: what was being made goes nowhere, and every engine goes now.
    // Their transcription may still run: their files go now, not when it ends.
    for (const entry of this.#finishing) {
      entry.dropped = true;
      entry.session.cancel();
      entry.cleaning.abort();
      rmSync(entry.path, { force: true });
    }
    this.#finishing.clear();
    this.#unloadNow();
    this.#deps.cleaner?.unload();
  }

  #keep(engine: AsrEngine): void {
    if (this.#loaded !== null && this.#loaded !== engine) void this.#loaded.unload();
    this.#loaded = engine;
    if (this.#unloadTimer !== null) clearTimeout(this.#unloadTimer);
    this.#unloadTimer = setTimeout(() => this.#unloadNow(), KEEP_LOADED_MS);
    this.#unloadTimer.unref?.();
  }

  #unloadNow(): void {
    if (this.#unloadTimer !== null) clearTimeout(this.#unloadTimer);
    this.#unloadTimer = null;
    // A dictation uses it now: asked again after the usual wait.
    if (this.active()) {
      this.#unloadTimer = setTimeout(() => this.#unloadNow(), KEEP_LOADED_MS);
      this.#unloadTimer.unref?.();
      return;
    }
    const engine = this.#loaded;
    this.#loaded = null;
    if (engine !== null) void engine.unload().catch(() => undefined);
    // The engines that only told the language go with it.
    for (const aux of this.#aux) {
      if (aux !== engine) void aux.unload().catch(() => undefined);
    }
    this.#aux.clear();
  }

  /** The language to ask `model` for: none for « auto », or for one it does not take. */
  #language(model: string, language: string): string | undefined {
    if (language === "auto") return undefined;
    const info = this.#deps.models().find((entry) => entry.artifactId === model);
    return info === undefined || info.languages.includes(language) ? language : undefined;
  }

  /**
   * « Automatique » with a model that cannot find the language (Cohere
   * Transcribe 03-2026): a model that hears it (Parakeet) writes the first seconds,
   * and the language is read from its words. Its result is never shown.
   */
  #guesser(model: string, language: string): Pick<SessionDeps, "guessLanguage"> {
    if (language !== "auto") return {};
    const models = this.#deps.models();
    const target = models.find((entry) => entry.artifactId === model);
    const hearer = models.find((entry) => entry.detectsLanguage && entry.available);
    if (target === undefined || target.detectsLanguage || hearer === undefined) return {};
    return {
      guessLanguage: async (samples) => {
        const engine = this.#deps.engineFor(hearer.artifactId);
        if (engine === null) return undefined;
        // Let go with the dictation's own engine, not kept loaded on its own.
        this.#aux.add(engine);
        const result = await engine.transcribe({
          id: `guess-${randomUUID()}`,
          samples,
          sampleRate: SAMPLE_RATE,
          speakers: false,
          timestamps: false,
        });
        const guessed = guessLanguage(result.text, target.languages);
        this.#log("dictation.language-guessed", { language: guessed ?? null });
        return guessed;
      },
    };
  }

  #log(event: string, fields: Record<string, string | number | boolean | null>): void {
    this.#deps.log?.(event, fields);
  }
}

function transcribedKey(
  episodeId: number,
  part: { readonly fromMs: number; readonly toMs: number } | undefined,
): string {
  return part === undefined ? `${episodeId}` : `${episodeId}:${part.fromMs}:${part.toMs}`;
}

/** The cleanup the settings ask for (ADR 064); null when it is off. */
function cleanupOf(settings: StoredSettings): CleanupChoice | null {
  return settings.cleanup === "off"
    ? null
    : { level: settings.cleanup, with: settings.cleanupWith };
}

/** A mutable copy, as the wire's types take it. */
function copyShortcut(
  shortcut: StoredSettings["shortcuts"][number],
): DictationSettings["shortcuts"][number] {
  return shortcut.kind === "chord" ? { ...shortcut, modifiers: [...shortcut.modifiers] } : shortcut;
}

function toApi(settings: StoredSettings): DictationSettings {
  return {
    ...settings,
    shortcuts: settings.shortcuts.map(copyShortcut),
    pasteLast:
      settings.pasteLast === null
        ? null
        : { ...settings.pasteLast, modifiers: [...settings.pasteLast.modifiers] },
  };
}

const dbfs = (meanSquare: number) =>
  meanSquare > 0 ? Math.round(10 * Math.log10(meanSquare)) : -120;

/** The loudest 10 ms and the whole file's level, in dBFS: why nothing was heard, in numbers. */
function levelsOf(path: string, samples: number): { peakDb: number; rmsDb: number } {
  const audio = readSamples(path, 0, samples);
  let squares = 0;
  let peak = 0;
  for (let at = 0; at + 160 <= audio.length; at += 160) {
    let frame = 0;
    for (let i = at; i < at + 160; i += 1) frame += ((audio[i] ?? 0) / 32768) ** 2;
    squares += frame;
    peak = Math.max(peak, frame / 160);
  }
  return { peakDb: dbfs(peak), rmsDb: dbfs(audio.length === 0 ? 0 : squares / audio.length) };
}

/** How many samples a dictation's file holds now; 0 when it is gone. */
function fileSamples(path: string): number {
  try {
    return Math.floor(statSync(path).size / 2);
  } catch {
    return 0;
  }
}

/** Samples [from, to) of a PCM16 LE file the helper is writing; what is not there yet is left out. */
export function readSamples(path: string, from: number, to: number): Int16Array {
  const bytes = Buffer.alloc(Math.max(0, to - from) * 2);
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return new Int16Array(0);
  }
  try {
    const read = readSync(fd, bytes, 0, bytes.length, from * 2);
    const whole = read - (read % 2);
    const out = new Int16Array(whole / 2);
    for (let i = 0; i < out.length; i += 1) out[i] = bytes.readInt16LE(i * 2);
    return out;
  } finally {
    closeSync(fd);
  }
}
