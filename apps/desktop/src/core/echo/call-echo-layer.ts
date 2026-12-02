import { Context, Effect, Layer } from "effect";
import { AnalysisQueue, TrackAudioSource } from "../analysis/analysis-layer";
import { CoreConfig } from "../config";
import { Database } from "../database";
import { log } from "../log";
import { Retention } from "../retention/retention";
import { CallEchoWork, createLeakCheckDetector } from "./call-echo-work";

// A call's microphone without the far voice (ADR 055), in the background: a
// call transcribed (its episode is closed and settled), and every 10 minutes
// for what changed otherwise (a split, a late region, a new tool), each call
// microphone waiting is looked at, one at a time. The tool runs at
// background quality of service; without it nothing is done and calls play
// level-matched only.

/** How often waiting calls are looked for when nothing woke the work. */
export const CALL_ECHO_INTERVAL_MS = 10 * 60_000;
/** After core starts, before the first look: startup's own work comes first. */
export const CALL_ECHO_FIRST_DELAY_MS = 45_000;

export class CallEcho extends Context.Service<
  CallEcho,
  {
    /** Looks for call microphones to look at now. */
    readonly wake: () => void;
  }
>()("sondine/core/CallEcho") {}

export const callEchoLayer = Layer.effect(
  CallEcho,
  Effect.gen(function* () {
    const db = yield* Database;
    const audio = yield* TrackAudioSource;
    const queue = yield* AnalysisQueue;
    const retention = yield* Retention;
    const config = yield* CoreConfig;
    const work = new CallEchoWork({
      db,
      dataDir: config.dataDir,
      reader: audio.reader,
      detector: createLeakCheckDetector(),
      tool: config.aecBinary === null ? null : { binary: config.aecBinary },
      publish: (publish) => Effect.runPromise(retention.exclusive(publish, 0)),
      scrub: (chunks) => Effect.runPromise(Effect.asVoid(retention.scrub(chunks))),
      log,
    });
    const wake = () => void work.wake();
    queue.onPublished(wake);
    const first = setTimeout(wake, CALL_ECHO_FIRST_DELAY_MS);
    const every = setInterval(wake, CALL_ECHO_INTERVAL_MS);
    first.unref();
    every.unref();
    yield* Effect.addFinalizer(() =>
      Effect.promise(() => {
        clearTimeout(first);
        clearInterval(every);
        return work.close();
      }),
    );
    return CallEcho.of({ wake });
  }),
);
