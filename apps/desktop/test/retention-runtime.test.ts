import { chmodSync, existsSync, readdirSync } from "node:fs";
import { dirname } from "node:path";
import { Effect, SubscriptionRef } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { Database } from "../src/core/database";
import { makeCoreRuntime } from "../src/core/runtime";
import { Retention } from "../src/core/retention/retention";
import { runRetentionPass } from "../src/core/retention/pass";
import { CoreState } from "../src/core/status/core-state";
import { startFakeHelper } from "./fake-helper/fake-helper";
import { layoutOf, RATE, SpoolFixture, type FixtureRun } from "./spool-fixture";
import { captureOptions, recordingMain, tempDataDir, waitUntil } from "./support";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

const DAY = 24 * 60 * 60 * 1_000;

function startCore() {
  const data = tempDataDir();
  cleanups.push(() => data.cleanup());
  const runtime = makeCoreRuntime(data.config(), recordingMain(), {
    ...captureOptions(data),
    helper: { helloTimeoutMs: 1_000, requestTimeoutMs: 2_000, incompatibleRetryMs: 200 },
    spans: { flushEvery: "1 seconds" },
  });
  cleanups.push(() => runtime.dispose());
  return { data, runtime };
}

/** Closed runs of three days ago whose audio retention already let go: only manifests left. */
async function spentRuns(
  runtime: ReturnType<typeof startCore>["runtime"],
  dataDir: string,
  count: number,
): Promise<FixtureRun[]> {
  const db = await runtime.runPromise(Database);
  const fixture = new SpoolFixture(db, dataDir);
  const runs: FixtureRun[] = [];
  for (let index = 0; index < count; index++) {
    const run = fixture.run({ startedWallMs: Date.now() - 3 * DAY + index * 1_000 });
    run.file("B");
    run.close();
    runs.push(run);
  }
  // A pass lets a bounded number of files go.
  for (;;) {
    const report = runRetentionPass(db, layoutOf(dataDir), {
      nowMs: Date.now(),
      reconciliation: () => ({ reconciled: true, liveRuns: new Set(), problemRuns: new Set() }),
    });
    if (report.evicted === 0) break;
  }
  return runs;
}

describe("spool retention in the core runtime", () => {
  it("runs after the first reconciliation and reports what the spool and archive hold", async () => {
    const data = tempDataDir();
    cleanups.push(() => data.cleanup());
    const runtime = makeCoreRuntime(data.config(), recordingMain(), {
      ...captureOptions(data),
      helper: { helloTimeoutMs: 1_000, requestTimeoutMs: 2_000, incompatibleRetryMs: 200 },
      spans: { flushEvery: "1 seconds" },
    });
    cleanups.push(() => runtime.dispose());

    // A run that ended three days ago: its spool file is past retention.
    const db = await runtime.runPromise(Database);
    const run = new SpoolFixture(db, data.dir).run({
      startedWallMs: Date.now() - 3 * 24 * 60 * 60 * 1_000,
    });
    const file = run.file("B".repeat(40));
    run.region(2 * RATE, 3 * RATE);
    run.close();
    expect(existsSync(file.pcm)).toBe(true);

    const fake = await startFakeHelper({ socketPath: data.socketPath, autoplay: null });
    cleanups.push(() => fake.close());
    const status = () =>
      runtime.runPromise(Effect.flatMap(CoreState, (state) => SubscriptionRef.get(state.status)));
    const retention = await waitUntil(
      async () => {
        const current = (await status()).retention;
        return current.archivedBytes > 0 && current;
      },
      { label: "a retention pass" },
    );
    expect(retention).toEqual({
      spoolBytes: 0,
      archivedBytes: retention.archivedBytes,
      blocked: 0,
      lastProblem: null,
    });
    expect(existsSync(file.pcm)).toBe(false);
  });

  it("goes on past a folder the disk refuses: the next ones go, and the status is updated", async () => {
    const { data, runtime } = startCore();
    const [refused, next] = await spentRuns(runtime, data.dir, 2);
    if (refused === undefined || next === undefined) throw new Error("no runs");
    chmodSync(refused.dir, 0o555);
    cleanups.push(() => chmodSync(refused.dir, 0o755));
    // A run whose audio this pass lets go: the status reports it.
    const db = await runtime.runPromise(Database);
    const run = new SpoolFixture(db, data.dir).run({ startedWallMs: Date.now() - 3 * DAY });
    const file = run.file("B".repeat(40));
    run.region(2 * RATE, 3 * RATE);
    run.close();

    const fake = await startFakeHelper({ socketPath: data.socketPath, autoplay: null });
    cleanups.push(() => fake.close());
    await waitUntil(() => !existsSync(next.dir), { label: "the next folder erased" });
    const retention = await waitUntil(
      async () => {
        const status = await runtime.runPromise(
          Effect.flatMap(CoreState, (state) => SubscriptionRef.get(state.status)),
        );
        return status.retention.archivedBytes > 0 && status.retention;
      },
      { label: "the status updated" },
    );
    expect(retention.lastProblem).toBeNull();
    // The erase ends without failing the pass (`retention.failed`).
    await new Promise((done) => setTimeout(done, 300));
    const after = await runtime.runPromise(
      Effect.flatMap(CoreState, (state) => SubscriptionRef.get(state.status)),
    );
    expect(after.retention.lastProblem).toBeNull();
    expect(existsSync(file.pcm)).toBe(false);
    expect(readdirSync(refused.dir).toSorted()).toEqual(["0000.jsonl"]);
  });

  it("lets a deletion, an import or a backup run while it erases", async () => {
    const { data, runtime } = startCore();
    const runs = await spentRuns(runtime, data.dir, 3_000);
    const track = dirname(runs[0]?.dir ?? "");
    const fake = await startFakeHelper({ socketPath: data.socketPath, autoplay: null });
    cleanups.push(() => fake.close());
    await waitUntil(() => readdirSync(track).length < runs.length, {
      timeoutMs: 15_000,
      label: "the erase started",
    });
    // The lock passes, scrubs and imports share: free while folders still go.
    const left = await runtime.runPromise(
      Effect.flatMap(Retention, (retention) =>
        retention.exclusive(() => readdirSync(track).length, 0),
      ),
    );
    expect(left).toBeGreaterThan(0);
    await waitUntil(() => readdirSync(track).length === 0, {
      timeoutMs: 15_000,
      label: "every folder erased",
    });
  }, 60_000);
});
