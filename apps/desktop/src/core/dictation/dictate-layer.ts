import {
  touchesDictations,
  dictationSettings,
  pruneSondineDictations,
  sondineDictationKept,
  loadAnalysisInput,
  recordSondineDictation,
  setDictationSettings,
  vocabularyOf,
} from "@sondine/db";
import {
  DICTATION_MODELS,
  dictationEngineFor,
  PARAKEET_ARTIFACT,
  type AsrEngine,
} from "@sondine/engines";
import { Context, Effect, Layer, PubSub } from "effect";
import { ParakeetEngineProvider, TrackAudioSource } from "../analysis/analysis-layer";
import { CoreConfig } from "../config";
import { Database } from "../database";
import { HelperClient } from "../helper/helper-client";
import { log } from "../log";
import { MainChannel } from "../main-channel";
import { Models } from "../models/models-layer";
import { AnalysisQueue } from "../analysis/analysis-layer";
import { EpisodeBuilder } from "../episodes/episode-builder";
import { CoreState } from "../status/core-state";
import { dictationNotes, type DictationNotes as Notes } from "./dictation-changes";
import { DictationController, type DictationModelInfo } from "./controller";

// Sondine's own dictation (ADR 056) in core's runtime: the controller, the
// helper's dictation events, the engines a dictation may use, and what main
// is told at start.

/** The engines a dictation may use, by catalog artifact. */
export class DictationEngines extends Context.Service<
  DictationEngines,
  {
    readonly engineFor: (model: string) => AsrEngine | null;
    readonly models: () => readonly DictationModelInfo[];
  }
>()("sondine/core/DictationEngines") {}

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
    const engines = new Map<string, { readonly path: string; readonly engine: AsrEngine }>();
    return DictationEngines.of({
      engineFor: (model) => {
        if (model === PARAKEET_ARTIFACT.artifactId) return parakeet.dictate();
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
    const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
    const request = (message: Parameters<typeof helper.request>[0]) =>
      run(
        helper.request(message).pipe(
          Effect.mapError(
            (error) =>
              new Error(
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
      record: (input) => recordSondineDictation(db, input, Date.now()),
      isKept: (uid) => sondineDictationKept(db, uid),
      episodeAudio: (episodeId) => {
        const reader = audio.reader();
        const input = loadAnalysisInput(db, episodeId);
        if (reader === null || input === null || input.context !== "dictation") return null;
        const parts = input.regions
          .filter((region) => region.trackKey.startsWith("input:"))
          .map((region) => {
            const sampleEnd = region.sliceEnd ?? region.runSampleEnd ?? region.sliceStart;
            return reader({
              trackRunId: region.trackRunId,
              sampleStart: region.sliceStart,
              sampleEnd: Math.max(region.sliceStart, sampleEnd),
            }).samples;
          });
        const total = parts.reduce((sum, part) => sum + part.length, 0);
        const out = new Int16Array(total);
        let at = 0;
        for (const part of parts) {
          out.set(part, at);
          at += part.length;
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
              controller.started(event.dictationId, event.private);
              return;
            case "dictation.progress":
              controller.progress(event.dictationId, event.samples, event.level, event.private);
              return;
            case "dictation.stopped":
              void controller.stopped(
                event.dictationId,
                event.samples,
                event.speechHeard,
                event.reason,
                event.private,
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
    controller.announce();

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
