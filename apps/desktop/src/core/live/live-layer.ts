import type { LivePartial, LiveStatus, Status } from "@sondine/api";
import {
  liveEnabled,
  loadLiveVoiceTurns,
  setLiveEnabled,
  type Database as Db,
  type SegmentInput,
} from "@sondine/db";
import { createLiveDiarizer, DIARIZER_ARTIFACT, type LiveDiarizer } from "@sondine/engines";
import { Context, Effect, Layer, Stream, SubscriptionRef } from "effect";
import {
  AnalysisQueue,
  ParakeetEngineProvider,
  SystemSignals,
  TrackAudioSource,
} from "../analysis/analysis-layer";
import { Importer } from "../capture/importer";
import { CoreConfig } from "../config";
import { Database } from "../database";
import { log } from "../log";
import { Models } from "../models/models-layer";
import { PersonBusy } from "../person-busy";
import { CoreState } from "../status/core-state";
import { LiveTranscriber, type LiveTiming } from "./live-transcriber";
import { LiveVoices, type LiveVoicesTiming } from "./live-voices";

// Near-live text in core (architecture §10, ADR 019): the user's switch, and
// the transcriber on its handle of Parakeet (analysis-layer.ts), started after
// the analysis queue recovered the speech workers; with who is speaking in it
// (ADR 068), where the diarizer DiCoW also uses is installed.

export class LiveText extends Context.Service<
  LiveText,
  {
    readonly setEnabled: (enabled: boolean) => LiveStatus;
    /** The sentence an open episode is hearing now; null when none. */
    readonly partial: (episodeId: number) => LivePartial;
    /** What was read live of an episode, published or not (ADR 065). */
    readonly segments: (episodeId: number) => readonly SegmentInput[];
    /**
     * The recorded call while annotating is on, and the episodes an annotation
     * is open on: read live whatever the setting (ADR 065).
     */
    readonly demand: (episodeIds: readonly number[]) => void;
    /** Each read of a demanded episode, as it comes (ADR 065's pointing phrases). */
    readonly onRead: (
      listener: (episodeId: number, segments: readonly SegmentInput[]) => void,
    ) => void;
  }
>()("sondine/core/LiveText") {}

export interface LiveOptions {
  readonly timing?: Partial<LiveTiming>;
  readonly voicesTiming?: Partial<LiveVoicesTiming>;
  readonly now?: () => number;
}

/**
 * The live diarizer on the installed weights, one per file; null while its
 * model or its worker is missing. Another one installed: the first ends.
 */
function diarizerOn(
  liveBinary: string | null,
  installed: Models["Service"]["installed"],
): () => LiveDiarizer | null {
  let current: { readonly path: string; readonly diarizer: LiveDiarizer } | null = null;
  return () => {
    if (liveBinary === null) return null;
    const artifact = installed(DIARIZER_ARTIFACT.artifactId);
    if (artifact?.path === current?.path) return current?.diarizer ?? null;
    void current?.diarizer.stop();
    current =
      artifact === null
        ? null
        : {
            path: artifact.path,
            diarizer: createLiveDiarizer({
              liveBinary,
              artifact,
              onCrash: (how) => log.warn("live.voices-ended", { how }),
            }),
          };
    return current?.diarizer ?? null;
  };
}

/** Read on both sides of a turn by the diarizer's rules: a published one is given it back. */
const TURN_PAD = 2_400;

const publishedTurns = (db: Db, episodeId: number) =>
  loadLiveVoiceTurns(db, episodeId).map((turn) => ({
    trackRunId: turn.trackRunId,
    from: Math.max(0, turn.sampleStart - TURN_PAD),
    to: turn.sampleEnd + TURN_PAD,
    voice: turn.voice,
  }));

export const liveTextLayer = (options: LiveOptions = {}) =>
  Layer.effect(
    LiveText,
    Effect.gen(function* () {
      const db = yield* Database;
      const state = yield* CoreState;
      const engines = yield* ParakeetEngineProvider;
      const audio = yield* TrackAudioSource;
      const signals = yield* SystemSignals;
      const models = yield* Models;
      const queue = yield* AnalysisQueue;
      const importer = yield* Importer;
      const config = yield* CoreConfig;
      const person = yield* PersonBusy;
      let status: Status = yield* SubscriptionRef.get(state.status);
      /** The recorded call and the episodes an annotation is open on (ADR 065). */
      let demanded: ReadonlySet<number> = new Set();
      const readers: ((episodeId: number, segments: readonly SegmentInput[]) => void)[] = [];
      // Unplugged or hot: the running request stops now, not at the next tick;
      // something deleted: what was read goes too.
      let wake = () => undefined as void;
      let deleted = () => undefined as void;
      yield* SubscriptionRef.changes(state.status).pipe(
        Stream.runForEach((next) =>
          Effect.sync(() => {
            const changed =
              next.power.onBattery !== status.power.onBattery ||
              next.power.thermalState !== status.power.thermalState;
            const gone = next.deletions !== status.deletions;
            status = next;
            if (gone) deleted();
            else if (changed) wake();
          }),
        ),
        Effect.forkScoped,
      );
      const update = (live: Partial<LiveStatus>) =>
        state.publish((current, nowMs) => ({
          ...current,
          live: { ...current.live, ...live },
          updatedAtMs: nowMs,
        }));
      update({ enabled: liveEnabled(db) });
      let heard = () => undefined as void;
      const voices = new LiveVoices({
        diarizer: diarizerOn(config.liveBinary, models.installed),
        readAudio: audio.reader,
        busy: person.dictating,
        onHeard: () => heard(),
        published: (episodeId) => publishedTurns(db, episodeId),
        log,
        ...(options.now === undefined ? {} : { now: options.now }),
        ...(options.voicesTiming === undefined ? {} : { timing: options.voicesTiming }),
      });
      const transcriber = new LiveTranscriber({
        db,
        voices,
        engine: engines.live,
        readAudio: audio.reader,
        conditions: async () => ({
          onBattery: status.power.onBattery,
          thermalState: status.power.thermalState,
          memoryPressure: (await signals.memory()).memoryPressure,
        }),
        deletions: () => status.deletions,
        blocked: () => queue.blocked(),
        onState: (live, revision) => update({ state: live, revision }),
        demanded: () => demanded,
        onRead: (episodeId, segments) => {
          for (const reader of readers) reader(episodeId, segments);
        },
        log,
        ...(options.now === undefined ? {} : { now: options.now }),
        ...(options.timing === undefined ? {} : { timing: options.timing }),
      });
      wake = () => transcriber.wake();
      heard = () => transcriber.nudge();
      // Each 2 s commit, at once rather than at the next tick: a second less on average.
      yield* SubscriptionRef.changes(importer.commits).pipe(
        Stream.runForEach(() => Effect.sync(() => transcriber.nudge())),
        Effect.forkScoped,
      );
      deleted = () => transcriber.deleted();
      models.onInstalled(() => transcriber.wake());
      transcriber.start();
      voices.start();
      yield* Effect.addFinalizer(() => Effect.promise(() => transcriber.stop()));
      return LiveText.of({
        partial: (episodeId) => transcriber.partial(episodeId),
        segments: (episodeId) => transcriber.segments(episodeId),
        demand: (episodeIds) => {
          const next = new Set(episodeIds);
          if (next.size === demanded.size && [...next].every((id) => demanded.has(id))) return;
          demanded = next;
          transcriber.wake();
        },
        onRead: (listener) => {
          readers.push(listener);
        },
        setEnabled: (enabled) => {
          setLiveEnabled(db, enabled, Date.now());
          update({ enabled });
          transcriber.wake();
          return { ...status.live, enabled };
        },
      });
    }),
  );
