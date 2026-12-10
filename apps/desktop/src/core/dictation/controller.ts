import { randomUUID } from "node:crypto";
import { mkdirSync, openSync, readSync, closeSync, rmSync } from "node:fs";
import { join } from "node:path";
import type {
  DictationCancelReason,
  DictationNative,
  DictationPermissionName,
  DictationSettings,
  DictationStatus,
} from "@sondine/api";
import type { Vocabulary } from "@sondine/core";
import type { DictationSettings as StoredSettings, SondineDictationInput } from "@sondine/db";
import { PARAKEET_ARTIFACT, type AsrEngine } from "@sondine/engines";
import type { DictationToMain } from "../../shared/core-messages";
import { guessLanguage } from "./language-guess";
import { dictationOutput } from "./output";
import { SAMPLE_RATE } from "./pieces";
import { DictationSession, type SessionDeps } from "./session";

// Sondine's own dictation in core (ADR 056). The key's process says when the
// user starts, stops or cancels (through main's client); the helper writes
// the microphone to a file and says how far; a session turns it into text
// while it is said; the text goes back to main to paste. A dictation made
// while Sondine listens is recorded, so its episode takes that text (ADR 020).

/** The engine stays loaded this long after the last dictation. */
export /** A text not kept (private, or not delivered yet) stays for « Recoller » this long. */
const LAST_IN_MEMORY_MS = 10 * 60_000;
const KEEP_LOADED_MS = 5 * 60_000;
/** The helper's `dictation.stopped` comes within this after `stop`, or the text is made from what came. */
const STOPPED_WITHIN_MS = 3_000;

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
  readonly record: (input: SondineDictationInput) => void;
  /** Whether a recorded dictation's text is still kept: gone once the user deleted it. */
  readonly isKept: (uid: string) => boolean;
  /** An episode's microphone audio, for « Refaire »; null when it has none any more. */
  readonly episodeAudio: (episodeId: number) => Int16Array | null;
  readonly now?: () => number;
  readonly log?: (event: string, fields: Record<string, string | number | boolean | null>) => void;
}

interface Current {
  readonly id: string;
  readonly path: string;
  readonly settings: StoredSettings;
  readonly engine: AsrEngine;
  readonly session: DictationSession;
  readonly startedWallMs: number;
  /** Paused or held: nothing of it is kept. */
  private: boolean;
  /** The microphone heard speech since it started: the key's helper then keeps it through a click. */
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
}

interface Delivered {
  readonly id: string;
  readonly text: string;
  readonly engineText: string;
  readonly model: string;
  readonly startedWallMs: number;
  readonly endedWallMs: number;
  readonly private: boolean;
  /** Its text went to the database: « Recoller » follows it there. */
  recorded: boolean;
  readonly deliveredAtMs: number;
}

export class DictationController {
  #current: Current | null = null;
  #last: Delivered | null = null;
  /** Dictations stopped, their text still being made: still cancelled or forgotten. */
  readonly #finishing = new Set<Current>();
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
    if (this.#current !== null) {
      this.#log("dictation.busy", {});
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
      heard: false,
      samples: 0,
      level: 0,
      text: "",
      stopped: false,
      dropped: false,
      endedWallMs: null,
      stopTimer: null,
    };
    this.#current = current;
    this.#keep(engine);
    this.#deps.post({ kind: "indicator", id, phase: "recording", level: 0 });
    // Loaded while the user speaks.
    if (engine.state() === "absent") void engine.load().catch(() => undefined);
    try {
      await this.#deps.helper.start(id, path);
    } catch (error) {
      if (this.#current !== current) return;
      this.#current = null;
      rmSync(path, { force: true });
      // The helper's `permission.denied`: no microphone access.
      const noMicrophone =
        error instanceof Error && /permission\.denied|micro/iu.test(error.message);
      this.#log("dictation.start-failed", { noMicrophone });
      this.#deps.post({ kind: "indicator", id, phase: "hidden" });
      this.#deps.post({ kind: "flash", id, flash: noMicrophone ? "no-microphone" : "error" });
    }
  }

  /** The helper started writing: whether it is private (a pause or a hold). */
  started(id: string, isPrivate: boolean): void {
    if (this.#current?.id === id) {
      this.#current.private ||= isPrivate;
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
   * `speech`: the helper's energy gate is open now.
   */
  progress(id: string, samples: number, level: number, isPrivate = false, speech = false): void {
    const current = this.#current;
    if (current?.id !== id || current.stopped) return;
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
      speechHeard: current.heard,
      ...(current.text === "" ? {} : { text: current.text }),
    });
  }

  async stop(id: string): Promise<void> {
    const current = this.#current;
    if (current?.id !== id || current.stopped) return;
    current.stopped = true;
    // The pass starts on what was said while the helper records its tail.
    current.session.release();
    this.#deps.post({ kind: "indicator", id, phase: "transcribing" });
    // Without the helper's word in time, the text is made from what came.
    current.stopTimer = setTimeout(() => {
      void this.stopped(id, current.samples, true, "stop");
    }, STOPPED_WITHIN_MS);
    try {
      await this.#deps.helper.stop(id);
    } catch {
      void this.stopped(id, current.samples, true, "stop");
    }
  }

  async stopped(
    id: string,
    samples: number,
    speechHeard: boolean,
    reason: string,
    isPrivate = false,
  ): Promise<void> {
    const current = this.#current;
    if (current?.id !== id) return;
    this.#current = null;
    current.private ||= isPrivate;
    current.endedWallMs = this.#now();
    if (current.stopTimer !== null) clearTimeout(current.stopTimer);
    current.stopped = true;
    const done = () => rmSync(current.path, { force: true });
    if (reason === "no-microphone" || reason === "error") {
      current.session.cancel();
      done();
      this.#deps.post({ kind: "indicator", id, phase: "hidden" });
      this.#deps.post({ kind: "flash", id, flash: reason === "error" ? "error" : "no-microphone" });
      return;
    }
    if (reason === "cancel") {
      current.session.cancel();
      done();
      this.#deps.post({ kind: "indicator", id, phase: "hidden" });
      return;
    }
    if (!speechHeard || samples === 0) {
      this.#log("dictation.nothing-heard", {
        samples,
        speechHeard,
        ...levelsOf(current.path, samples),
      });
      current.session.cancel();
      done();
      this.#deps.post({ kind: "indicator", id, phase: "hidden" });
      this.#deps.post({ kind: "flash", id, flash: "nothing-heard" });
      return;
    }
    this.#finishing.add(current);
    try {
      const result = await current.session.finish(samples);
      // Cancelled (⎋, its helper gone) or its time forgotten meanwhile: nothing goes out.
      if (current.dropped) {
        this.#deps.post({ kind: "indicator", id, phase: "hidden" });
        return;
      }
      const text = dictationOutput(result.text, this.#deps.vocabulary());
      this.#log("dictation.done", {
        model: current.settings.model,
        audioMs: result.audioMs,
        releaseToTextMs: result.releaseToTextMs,
        early: result.early,
        pieces: result.pieces,
        reason,
        private: current.private,
        empty: text === "",
      });
      this.#deps.post({ kind: "indicator", id, phase: "hidden" });
      if (text === "") {
        this.#deps.post({ kind: "flash", id, flash: "nothing-heard" });
        return;
      }
      this.#last = {
        id,
        text,
        engineText: result.text,
        model: current.settings.model,
        startedWallMs: current.startedWallMs,
        endedWallMs: current.endedWallMs ?? this.#now(),
        private: current.private,
        recorded: false,
        deliveredAtMs: this.#now(),
      };
      this.#deps.post({ kind: "deliver", id, text, output: current.settings.output });
      // The longest dictation reached: what was said went, and the capsule says why.
      if (reason === "limit") this.#deps.post({ kind: "flash", id, flash: "limit" });
    } catch (error) {
      if (current.dropped) return;
      this.#log("dictation.failed", {
        model: current.settings.model,
        code: error instanceof Error ? error.name : "error",
      });
      this.#deps.post({ kind: "indicator", id, phase: "hidden" });
      this.#deps.post({ kind: "flash", id, flash: "error" });
    } finally {
      this.#finishing.delete(current);
      done();
      this.#keep(current.engine);
    }
  }

  /**
   * `reason`, from the key's helper: `other-key` (a key or a click came with
   * one key alone) is said in the capsule; ⎋ and a tap were meant.
   */
  async cancel(id: string, reason?: DictationCancelReason): Promise<void> {
    const finishing = [...this.#finishing].find((entry) => entry.id === id);
    if (finishing !== undefined) {
      // Its text is being made: dropped when it comes, and nothing is pasted.
      finishing.dropped = true;
      finishing.session.cancel();
      this.#deps.post({ kind: "indicator", id, phase: "hidden" });
      return;
    }
    const current = this.#current;
    if (current?.id !== id) return;
    this.#current = null;
    current.dropped = true;
    if (current.stopTimer !== null) clearTimeout(current.stopTimer);
    current.session.cancel();
    // Its engine goes after the usual wait, as after a dictation.
    this.#keep(current.engine);
    this.#log("dictation.cancelled", {
      reason: reason ?? null,
      ms: this.#now() - current.startedWallMs,
      heard: current.heard,
      private: current.private,
    });
    this.#deps.post({ kind: "indicator", id, phase: "hidden" });
    // Not meant: the capsule says so, and where it is kept: Sondine listening,
    // its speech made an episode of Dictées (silence makes none).
    if (reason === "other-key") {
      const kept = !current.private && current.heard;
      this.#deps.post({ kind: "flash", id, flash: kept ? "cancelled-kept" : "cancelled" });
    }
    try {
      await this.#deps.helper.cancel(id);
    } catch {
      // The file goes either way.
    }
    rmSync(current.path, { force: true });
  }

  delivered(
    id: string,
    outcome: "pasted" | "copied" | "secure-input" | "refused",
    appBundleId: string | null,
  ): void {
    const last = this.#last;
    if (last?.id !== id) return;
    // During a pause nothing is kept (ADR 056).
    if (last.private) return;
    last.recorded = true;
    this.#deps.record({
      uid: last.id,
      startedWallMs: last.startedWallMs,
      endedWallMs: last.endedWallMs,
      engineText: last.engineText,
      text: last.text,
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

  async redo(episodeId: number, model: string | undefined): Promise<{ text: string | null }> {
    const settings = this.#deps.settings();
    const chosen = model ?? settings.model;
    const engine = this.#deps.engineFor(chosen);
    if (engine === null) return { text: null };
    const audio = this.#deps.episodeAudio(episodeId);
    if (audio === null || audio.length === 0) return { text: null };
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
    if (text === "") return { text: null };
    this.#deps.post({ kind: "deliver", id: randomUUID(), text, output: "copy" });
    return { text };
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
  }

  /** Stops whatever goes on and lets the engine go: core is closing. */
  async close(): Promise<void> {
    const current = this.#current;
    if (current !== null) await this.cancel(current.id);
    // Core is closing: what was being made goes nowhere, and every engine goes now.
    // Their transcription may still run: their files go now, not when it ends.
    for (const entry of this.#finishing) {
      entry.dropped = true;
      entry.session.cancel();
      rmSync(entry.path, { force: true });
    }
    this.#finishing.clear();
    this.#unloadNow();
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
    if (this.#current !== null || this.#finishing.size > 0) {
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
