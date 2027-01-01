import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir, totalmem } from "node:os";
import { basename, dirname, join } from "node:path";
import type { DictationCleanupStatus } from "@sondine/api";
import {
  claudeDictationAccepted,
  listVocabulary,
  keepPausedDictation,
  markSondineDictation,
  touchesDictations,
  dictationSettings,
  pruneSondineDictations,
  sondineDictationKept,
  episodeWallTime,
  loadAnalysisInput,
  recordSondineDictation,
  setDictationSettings,
  vocabularyOf,
} from "@sondine/db";
import {
  CLEANUP_ARTIFACT,
  createCleanupEngine,
  DICTATION_MODELS,
  dictationEngineFor,
  isParakeetArtifact,
  type AsrEngine,
  type TextEngine,
} from "@sondine/engines";
import { Context, Effect, Layer, PubSub, Stream, SubscriptionRef } from "effect";
import { ParakeetEngineProvider, TrackAudioSource } from "../analysis/analysis-layer";
import { CoreConfig } from "../config";
import { DATA_LAYOUT } from "../../shared/data-layout";
import { microphonePaused } from "../listening";
import { Database } from "../database";
import { HelperClient } from "../helper/helper-client";
import { log } from "../log";
import { MainChannel } from "../main-channel";
import { Models } from "../models/models-layer";
import { AnalysisQueue } from "../analysis/analysis-layer";
import { EpisodeBuilder } from "../episodes/episode-builder";
import { CoreState } from "../status/core-state";
import { PersonBusy } from "../person-busy";
import { dictationNotes, type DictationNotes as Notes } from "./dictation-changes";
import { DictationController, HelperLate, type DictationModelInfo } from "./controller";
import { SAMPLE_RATE } from "./pieces";
import { dictationStretches } from "./episode-audio";
import { archiveDictation } from "./keep-paused";
import { DictationCleaner } from "./cleaner";
import { aiProviders } from "../chat/ai-providers";
import { prepareWorkDirectory } from "../chat/chat-service";
import { TextServerTurns } from "../text-server-turns";

// Sondine's own dictation (ADR 056) in core's runtime: the controller, the
// helper's dictation events, the engines a dictation may use, and what main
// is told at start.

/** The engines a dictation may use, by catalog artifact. */
export class DictationEngines extends Context.Service<
  DictationEngines,
  {
    readonly engineFor: (model: string) => AsrEngine | null;
    readonly models: () => readonly DictationModelInfo[];
    /** The cleanup's model on this Mac (ADR 064), once installed; null otherwise. */
    readonly cleanupEngine: () => TextEngine | null;
    /** Whether this Mac can clean: `unavailable` without a text server, `memory` under 16 GB. */
    readonly cleanupOnMac: () => DictationCleanupStatus["mac"];
  }
>()("sondine/core/DictationEngines") {}

/** The cleanup server's socket, beside the journal's: `sondine-text.sock` → `sondine-text-cleanup.sock`. */
export function cleanupSocket(journalSocket: string): string {
  const name = basename(journalSocket).replace(/\.sock$/u, "");
  return join(dirname(journalSocket), `${name}-cleanup.sock`);
}

/**
 * Parakeet through its own handle on the worker it shares (ADR 020), and the
 * models on transcribe.cpp once installed (`dictationEngineFor`). One engine
 * per installed file, so a worker is never started twice for one model.
 */
export const dictationEnginesLayer = Layer.effect(
  DictationEngines,
  Effect.gen(function* () {
    const parakeet = yield* ParakeetEngineProvider;
    const config = yield* CoreConfig;
    const models = yield* Models;
    const turns = yield* TextServerTurns;
    const engines = new Map<string, { readonly path: string; readonly engine: AsrEngine }>();
    const server = config.textServer;
    let cleanup: { readonly path: string; readonly engine: TextEngine } | null = null;
    const cleanupOnMac = (): DictationCleanupStatus["mac"] => {
      if (server === null) return "unavailable";
      if (totalmem() < CLEANUP_ARTIFACT.minimumMemoryBytes) return "memory";
      return models.installed(CLEANUP_ARTIFACT.artifactId) === null ? "missing" : "ready";
    };
    // The journal lets this model go before it loads its own (ADR 064).
    turns.registerCleanup(() => cleanup?.engine ?? null);
    return DictationEngines.of({
      cleanupOnMac,
      cleanupEngine: () => {
        const can = cleanupOnMac();
        if (server === null || can === "unavailable" || can === "memory") return null;
        const installed = models.installed(CLEANUP_ARTIFACT.artifactId);
        if (installed === null) return null;
        if (cleanup?.path !== installed.path) {
          // A file replaced while core runs: the old server goes.
          if (cleanup !== null) void cleanup.engine.unload().catch(() => undefined);
          cleanup = {
            path: installed.path,
            engine: createCleanupEngine({
              server: server.binary,
              socket: cleanupSocket(server.socket),
              artifact: installed,
              beforeSpawn: () => turns.beforeCleanup(),
              onExit: (exit) => {
                if (!exit.expected) {
                  log.warn("dictation.cleanup-server-exited", {
                    code: exit.code,
                    signal: exit.signal,
                    during: exit.during,
                  });
                }
              },
            }),
          };
        }
        return cleanup.engine;
      },
      engineFor: (model) => {
        // v3's id too, as a setting stored before Ultra: the same worker, on Ultra once it is there.
        if (isParakeetArtifact(model)) return parakeet.dictate();
        const installed = models.installed(model);
        if (installed === null) return null;
        const known = engines.get(model);
        if (known?.path === installed.path) return known.engine;
        const engine = dictationEngineFor(model, {
          transcribeBinary: config.transcribeBinary,
          installed,
        });
        if (engine !== null) engines.set(model, { path: installed.path, engine });
        return engine;
      },
      models: () =>
        DICTATION_MODELS.map((model) => ({
          artifactId: model.artifactId,
          runtime: model.runtime,
          languages: model.languages,
          detectsLanguage: model.detectsLanguage,
          waitMs: model.waitMs,
          highlight: model.highlight,
          retired: model.retired,
          available:
            model.runtime === "speech.cpp"
              ? config.speechBinary !== null
              : config.transcribeBinary !== null,
        })),
    });
  }),
);

const PRUNE_EVERY_MS = 3_600_000;

export class Dictate extends Context.Service<Dictate, DictationController>()(
  "sondine/core/Dictate",
) {}

export const dictateLayer = Layer.effect(
  Dictate,
  Effect.gen(function* () {
    const db = yield* Database;
    const config = yield* CoreConfig;
    const main = yield* MainChannel;
    const helper = yield* HelperClient;
    const engines = yield* DictationEngines;
    const audio = yield* TrackAudioSource;
    const queue = yield* AnalysisQueue;
    const busy = yield* PersonBusy;
    const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
    // The user's Claude for the cleanup (ADR 063, ADR 064): confined as the
    // journal's, Sonnet, in a private empty folder of its own.
    const claude = aiProviders(config).find((provider) => provider.id === "claude");
    const tag = createHash("sha256").update(config.dataDir).digest("hex").slice(0, 12);
    const workDirectory = join(tmpdir(), `app.sondine.dictation-${tag}`);
    prepareWorkDirectory(workDirectory);
    const claudeText =
      claude === undefined ? null : claude.text({ model: "sonnet", effort: null, workDirectory });
    const cleaner = new DictationCleaner({
      mac: engines.cleanupEngine,
      // Asked again at each use: a yes withdrawn, or Claude turned off, sends nothing.
      claude: () => (claudeDictationAccepted(db) ? claudeText : null),
      terms: () => {
        const { words, people } = listVocabulary(db);
        return [...words.map((entry) => entry.word), ...people];
      },
      log: (event, fields) => log.info(event, fields),
    });
    const request = (message: Parameters<typeof helper.request>[0]) =>
      run(
        helper.request(message).pipe(
          // No ack in time is late, not a refusal: the dictation waits (amended 2026-12-25).
          Effect.mapError((error) =>
            error._tag === "HelperTimeout"
              ? new HelperLate(error.request)
              : new Error(
                  error._tag === "HelperRejected" ? `${error.code}: ${error.message}` : error._tag,
                ),
          ),
          Effect.asVoid,
        ),
      );
    const controller = new DictationController({
      dataDir: config.dataDir,
      settings: () => dictationSettings(db),
      saveSettings: (next) => setDictationSettings(db, next, Date.now()),
      post: (message) => main.post({ type: "dictation", message }),
      helper: {
        start: (id, path) => request({ type: "dictation.start", dictationId: id, path }),
        stop: (id) => request({ type: "dictation.stop", dictationId: id }),
        cancel: (id) => request({ type: "dictation.cancel", dictationId: id }),
      },
      engineFor: engines.engineFor,
      models: engines.models,
      vocabulary: () => vocabularyOf(db),
      cleaner,
      cleanupStatus: () => ({
        // Development only (devCleanup): as if the model were in, and with `slow` its last cleanups late.
        mac: config.cleanupDev === null ? engines.cleanupOnMac() : "ready",
        macTooSlow: config.cleanupDev === "slow" || cleaner.macTooSlow(),
        macModel: CLEANUP_ARTIFACT.artifactId,
        claude: claudeDictationAccepted(db) ? "ready" : "consent",
      }),
      record: (input) => recordSondineDictation(db, input, Date.now()),
      mark: (mark) => markSondineDictation(db, mark, Date.now()),
      paused: () => microphonePaused(db),
      keepPaused: (input) => {
        const archived = archiveDictation(
          input.path,
          input.samples,
          {
            dataDir: config.dataDir,
            archiveDir: DATA_LAYOUT.archiveDir,
            spoolDir: config.spoolDir,
          },
          input.uid,
        );
        if (archived === null) return;
        let kept: ReturnType<typeof keepPausedDictation>;
        try {
          kept = keepPausedDictation(db, {
            uid: input.uid,
            sampleRate: SAMPLE_RATE,
            sampleCount: archived.sampleCount,
            startedWallMs: input.startedWallMs,
            archiveRelPath: archived.archiveRelPath,
            spoolRelPath: archived.spoolRelPath,
            chunks: archived.chunks,
            cancelled: input.cancelled,
            nowMs: Date.now(),
          });
        } catch (error) {
          rmSync(dirname(archived.path), { recursive: true, force: true });
          throw error;
        }
        // Its time was deleted meanwhile: its audio goes too.
        if (kept === null) {
          rmSync(dirname(archived.path), { recursive: true, force: true });
          return;
        }
        // Its transcript is the text delivered, at once.
        queue.wake();
      },
      isKept: (uid) => sondineDictationKept(db, uid),
      episodeSpan: (episodeId) => episodeWallTime(db, episodeId, Date.now()),
      episodeAudio: (episodeId, part) => {
        const reader = audio.reader();
        const input = loadAnalysisInput(db, episodeId);
        if (reader === null || input === null || input.context !== "dictation") return null;
        const pieces = dictationStretches(input.regions, part).map(
          (stretch) => reader(stretch).samples,
        );
        const total = pieces.reduce((sum, piece) => sum + piece.length, 0);
        const out = new Int16Array(total);
        let at = 0;
        for (const piece of pieces) {
          out.set(piece, at);
          at += piece.length;
        }
        return out;
      },
      log: (event, fields) => log.info(event, fields),
    });

    // Subscribe now, before the connection loop starts, so no event is missed.
    const subscription = yield* PubSub.subscribe(helper.events);
    yield* PubSub.take(subscription).pipe(
      Effect.tap((event) =>
        Effect.sync(() => {
          switch (event.type) {
            case "dictation.started":
              controller.started(event.dictationId, event.private, event.held);
              return;
            case "dictation.progress":
              controller.progress(
                event.dictationId,
                event.samples,
                event.level,
                event.private,
                event.speech,
                event.held,
              );
              return;
            case "dictation.stopped":
              void controller.stopped(
                event.dictationId,
                event.samples,
                event.speechHeard,
                event.reason,
                event.private,
                event.held,
              );
              return;
            default:
              return;
          }
        }),
      ),
      Effect.forever,
      Effect.forkScoped,
    );
    // The helper gone: what it was ending is made from its file at once.
    yield* SubscriptionRef.changes(helper.connection).pipe(
      Stream.runForEach((connection) =>
        Effect.sync(() => {
          if (connection.state !== "connected") controller.helperGone();
        }),
      ),
      Effect.forkScoped,
    );
    controller.announce();
    busy.register("dictation", () => controller.active());

    // A dictation's kept text goes after a day, whether another dictation comes or not.
    const prune = () => pruneSondineDictations(db, Date.now());
    prune();
    const pruning = setInterval(prune, PRUNE_EVERY_MS);
    pruning.unref();
    yield* Effect.addFinalizer(() => Effect.sync(() => clearInterval(pruning)));
    yield* Effect.addFinalizer(() => Effect.promise(() => controller.close()));
    return Dictate.of(controller);
  }),
);

/** What changes the dictations' history, said to the windows (`Status.dictations`). */
export class DictationNotes extends Context.Service<DictationNotes, Notes>()(
  "sondine/core/DictationNotes",
) {}

/**
 * After a pass or a publication that touched a dictation, `Status.dictations`
 * grows; transcript edits and undo say so through the same service.
 */
export const dictationNotesLayer = Layer.effect(
  DictationNotes,
  Effect.gen(function* () {
    const db = yield* Database;
    const state = yield* CoreState;
    const builder = yield* EpisodeBuilder;
    const queue = yield* AnalysisQueue;
    const notes = dictationNotes(
      (episodeIds) => touchesDictations(db, episodeIds),
      () =>
        state.publish((status, updatedAtMs) => ({
          ...status,
          dictations: status.dictations + 1,
          updatedAtMs,
        })),
    );
    queue.onPublished((episodeId) => notes.touched([episodeId]));
    const offPassed = builder.onPassed((report) => {
      // A deleted episode can no longer be read: it may have been a dictation.
      if (report.deleted.length > 0) notes.maybe();
      else
        notes.touched([...report.created, ...report.closed, ...report.bumped, ...report.repaired]);
    });
    yield* Effect.addFinalizer(() => Effect.sync(offPassed));
    return DictationNotes.of(notes);
  }),
);
