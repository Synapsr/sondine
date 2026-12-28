import { Deferred, Effect, Layer, Stream, SubscriptionRef } from "effect";
import { expect, it } from "vitest";
import { HealthEvent } from "@sondine/protocol";
import { CoreState, coreStateLayer, ringBehind } from "./core-state";

it("publishes from a plain callback while another fiber holds the status", async () => {
  const program = Effect.gen(function* () {
    const state = yield* CoreState;
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    // A fiber inside `changes` setup or an update: the ref's lock is taken.
    yield* Effect.forkChild(
      state.status.semaphore.withPermit(
        Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
      ),
    );
    yield* Deferred.await(entered);
    // What the scheduler did: runSync throws here (its update still lands later).
    expect(() =>
      Effect.runSync(state.update((status) => ({ ...status, updatedAtMs: 1 }))),
    ).toThrow();
    expect(() => state.publish((status) => ({ ...status, updatedAtMs: 42 }))).not.toThrow();
    yield* Deferred.succeed(release, undefined);
    // Until publish's change lands, behind runSync's in the lock's queue: on
    // the event, not after a delay a loaded Mac can outlast.
    yield* SubscriptionRef.changes(state.status).pipe(
      Stream.takeUntil((status) => status.updatedAtMs === 42),
      Stream.runDrain,
    );
    return (yield* SubscriptionRef.get(state.status)).updatedAtMs;
  });
  const updatedAtMs = await Effect.runPromise(
    Effect.scoped(program.pipe(Effect.provide(Layer.fresh(coreStateLayer)))),
  );
  expect(updatedAtMs).toBe(42);
});

it("describes a ring more than 1 s behind by its kind and its syncs, never by its device", () => {
  const ms = (value: number) => value * 1_000_000;
  const event = HealthEvent.parse({
    type: "health",
    at: { hostTicks: "124896789012", continuousNs: "12404032875500" },
    windowMs: 60_000,
    process: { footprintBytes: 31_457_280, cpuNs: 180_000_000, wakeups: 1_520 },
    tracks: [
      {
        trackKey: "input:BuiltInMicrophoneDevice",
        ringHighWaterMs: 10_900,
        ringOverflows: 128,
        droppedSamples: 1_124_800,
      },
      { trackKey: "system:other", ringHighWaterMs: 250, ringOverflows: 0, droppedSamples: 0 },
    ].map((track, index) => ({
      ...track,
      runId: `1b0e6c52-3f4a-4d8b-9c21-7e5f9a0b1c2${index}`,
      stream: "running",
      measuredRate: 96_000,
      level: -50,
      zeroRunMs: 0,
      overloads: 0,
    })),
    stages: [
      ["spool-fsync", "input:BuiltInMicrophoneDevice", 151],
      ["manifest-fsync", "input:BuiltInMicrophoneDevice", 142],
      ["spool-fsync", "system:other", 900],
    ].map(([stage, trackKey, max]) => ({
      stage,
      trackKey,
      count: 2,
      sum: ms(Number(max) * 2),
      p50: ms(Number(max)),
      p95: ms(Number(max)),
      max: ms(Number(max)),
    })),
  });
  expect(ringBehind(event)).toEqual([
    {
      trackKind: "input",
      ringHighWaterMs: 10_900,
      spoolFsyncMaxMs: 151,
      manifestFsyncMaxMs: 142,
      ringOverflows: 128,
      droppedSamples: 1_124_800,
    },
  ]);
});
