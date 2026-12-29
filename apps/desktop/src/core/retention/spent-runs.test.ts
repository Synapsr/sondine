import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDatabase, type OpenedDatabase } from "@sondine/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { layoutOf, SpoolFixture, T0, type FixtureRun } from "../../../test/spool-fixture";
import { migrationsDir, tempDataDir, type TempDataDir } from "../../../test/support";
import type { ReconciliationState } from "../capture/capture-importer";
import { reconcileSpool } from "../capture/spool-reconciler";
import { runRetentionPass, retentionPolicy } from "./pass";
import {
  eraseSpentRuns,
  SPENT_RUN_AGE_MS,
  type SpentRunsInput,
  type SpentRunsReport,
} from "./spent-runs";

// The folder of a run whose audio is all gone goes a day after the run ended
// (ADR 016, amended 2026-12-29); each condition, alone, keeps it.

const DAY = 24 * 60 * 60 * 1_000;
const policy = { ...retentionPolicy, regionRecordHorizonMs: 5_000 };

const vouched = (
  extra: { live?: readonly string[]; problems?: readonly string[] } = {},
): ReconciliationState => ({
  reconciled: true,
  liveRuns: new Set(extra.live ?? []),
  problemRuns: new Set(extra.problems ?? []),
});

describe("erasing spent runs", () => {
  let data: TempDataDir;
  let db: OpenedDatabase;
  let spool: SpoolFixture;

  beforeEach(() => {
    data = tempDataDir();
    db = openDatabase(join(data.dir, "sondine.db"), { migrationsFolder: migrationsDir });
    spool = new SpoolFixture(db, data.dir);
  });
  afterEach(() => {
    db.close();
    data.cleanup();
  });

  const layout = () => layoutOf(data.dir);
  const later = T0 + 3 * DAY;

  function erase(
    reconciliation: ReconciliationState = vouched(),
    options: Partial<SpentRunsInput> = {},
  ): SpentRunsReport {
    const steps = eraseSpentRuns(db, layout(), {
      nowMs: later,
      reconciliation: () => reconciliation,
      ...options,
    });
    for (;;) {
      const step = steps.next();
      if (step.done === true) return step.value;
    }
  }

  /** A closed run of two files whose audio retention evicted, as on any Mac a day later. */
  function spentRun(): FixtureRun {
    const run = spool.run();
    run.file("BBgB");
    run.file("BB");
    run.close();
    const report = runRetentionPass(db, layout(), {
      nowMs: T0 + 2 * DAY,
      reconciliation: () => vouched(),
      policy,
    });
    expect(report.evicted).toBeGreaterThanOrEqual(2);
    expect(readdirSync(run.dir).toSorted()).toEqual(["0000.jsonl", "0001.jsonl"]);
    return run;
  }

  const sql = (text: string, ...values: (string | number)[]) => db.statement(text).run(...values);

  it("erases the folder of a spent run, keeps its track folder and its rows, and does it once", () => {
    const run = spentRun();
    const rows = () =>
      db
        .statement("SELECT (SELECT count(*) FROM chunks) + (SELECT count(*) FROM gaps) AS n")
        .get()?.["n"];
    const before = rows();
    const report = erase();
    expect(report).toMatchObject({ folders: 1, erased: 1, manifests: 2, stopped: false, held: {} });
    expect(existsSync(run.dir)).toBe(false);
    expect(existsSync(join(run.dir, ".."))).toBe(true);
    expect(rows()).toBe(before);
    expect(erase()).toMatchObject({ folders: 0, erased: 0, manifests: 0 });
  });

  it.each([
    [
      "not_closed",
      (run: FixtureRun) => sql("UPDATE track_runs SET state = 'sealed' WHERE id = ?", run.id),
    ],
    [
      "recent",
      (run: FixtureRun) =>
        sql(
          "UPDATE track_runs SET ended_wall_ms = ? WHERE id = ?",
          later - SPENT_RUN_AGE_MS + 1,
          run.id,
        ),
    ],
    [
      "file_not_expired",
      (run: FixtureRun) =>
        sql("UPDATE spool_files SET state = 'closed' WHERE track_run_id = ? AND seq = 1", run.id),
    ],
    [
      "uncovered",
      (run: FixtureRun) =>
        sql("UPDATE track_runs SET sample_end = sample_end + 16000 WHERE id = ?", run.id),
    ],
    ["other_entry", (run: FixtureRun) => writeFileSync(join(run.dir, "0001.pcm"), "")],
    ["other_entry", (run: FixtureRun) => writeFileSync(join(run.dir, "notes"), "")],
    ["other_entry", (run: FixtureRun) => mkdirSync(join(run.dir, "inside"))],
  ] as const)("keeps the folder when %s", (reason, change) => {
    const run = spentRun();
    change(run);
    const report = erase();
    expect(report.held).toEqual({ [reason]: 1 });
    expect(report.erased).toBe(0);
    expect(existsSync(run.dir)).toBe(true);
  });

  it("keeps the folder of a live run, of a run with a problem, and every folder unreconciled", () => {
    const run = spentRun();
    expect(erase(vouched({ live: [run.uid] })).held).toEqual({ live: 1 });
    expect(erase(vouched({ problems: [run.uid] })).held).toEqual({ problem: 1 });
    const unreconciled = { ...vouched(), reconciled: false };
    expect(erase(unreconciled)).toMatchObject({ folders: 0, erased: 0, stopped: true });
    expect(existsSync(run.dir)).toBe(true);
  });

  it("keeps a folder the database does not know, and a run with no spool file", () => {
    const unknown = join(
      data.dir,
      layout().spoolDir,
      "input-BuiltInMicrophoneDevice",
      "99999999-0000-4000-8000-000000000001",
    );
    mkdirSync(unknown, { recursive: true });
    writeFileSync(join(unknown, "0000.jsonl"), "");
    const empty = spool.run();
    empty.close();
    sql("UPDATE track_runs SET ended_wall_ms = ? WHERE id = ?", T0, empty.id);
    mkdirSync(empty.dir, { recursive: true });
    writeFileSync(join(empty.dir, "0000.jsonl"), "");
    expect(erase().held).toEqual({ unknown_run: 1, no_spool_file: 1 });
    expect(existsSync(unknown)).toBe(true);
    expect(existsSync(empty.dir)).toBe(true);
  });

  it("finishes a folder a crash left half erased, and reconciliation sees nothing, clock set back or not", () => {
    const run = spentRun();
    const crash = () => {
      throw new Error("crash");
    };
    let removals = 0;
    expect(() =>
      erase(vouched(), {
        beforeRemove: () => {
          removals += 1;
          if (removals === 2) crash();
        },
      }),
    ).toThrow("crash");
    expect(readdirSync(run.dir)).toEqual(["0001.jsonl"]);

    const gaps = () => db.statement("SELECT count(*) AS n FROM gaps").get()?.["n"];
    const before = gaps();
    // Now, and a clock set back to an hour after the run ended.
    for (const nowMs of [later, T0 + 60 * 60 * 1_000]) {
      const report = reconcileSpool(db, {
        spoolRoot: join(data.dir, layout().spoolDir),
        spoolDir: layout().spoolDir,
        sessionId: "11111111-2222-4333-8444-000000000000",
        liveRuns: new Set(),
        vadVersion: "1",
        nowMs,
        bootWallMs: T0 - DAY,
      });
      expect(report).toMatchObject({
        problems: [],
        gaps: 0,
        chunks: 0,
        runsClosed: 0,
        runsImported: 0,
      });
    }
    expect(gaps()).toBe(before);

    expect(erase()).toMatchObject({ erased: 1, manifests: 1 });
    expect(existsSync(run.dir)).toBe(false);
    // Emptied but not removed: the next pass removes it too.
    const second = spentRun();
    expect(() =>
      erase(vouched(), { beforeRemove: (path) => path === second.dir && crash() }),
    ).toThrow("crash");
    expect(readdirSync(second.dir)).toEqual([]);
    expect(erase()).toMatchObject({ erased: 1, manifests: 0 });
  });

  it("counts a folder the disk refuses and goes on with the next ones", () => {
    const refused = spentRun();
    const next = spentRun();
    chmodSync(refused.dir, 0o555);
    try {
      expect(erase()).toMatchObject({
        folders: 2,
        erased: 1,
        failed: 1,
        firstError: "EACCES",
        stopped: false,
      });
      expect(existsSync(next.dir)).toBe(false);
      expect(readdirSync(refused.dir).toSorted()).toEqual(["0000.jsonl", "0001.jsonl"]);
    } finally {
      chmodSync(refused.dir, 0o755);
    }
    expect(erase()).toMatchObject({ erased: 1, failed: 0, firstError: null });
  });

  it("counts a track folder it cannot list, and erases the others", () => {
    const run = spentRun();
    const other = join(data.dir, layout().spoolDir, "input-Other");
    mkdirSync(other);
    chmodSync(other, 0o000);
    try {
      expect(erase()).toMatchObject({ erased: 1, failed: 1, firstError: "EACCES" });
      expect(existsSync(run.dir)).toBe(false);
    } finally {
      chmodSync(other, 0o755);
    }
  });

  it("hands the loop back between slices, and stops when reconciliation stops vouching", () => {
    const runs = [spentRun(), spentRun(), spentRun()];
    let yields = 0;
    const steps = eraseSpentRuns(db, layout(), {
      nowMs: later,
      reconciliation: () => vouched(),
      sliceMs: 0,
    });
    let step = steps.next();
    while (step.done !== true) {
      yields += 1;
      step = steps.next();
    }
    expect(yields).toBeGreaterThanOrEqual(runs.length - 1);
    expect(step.value.erased).toBe(3);

    const more = [spentRun(), spentRun()];
    let asked = 0;
    const report = erase(vouched(), {
      reconciliation: () => {
        asked += 1;
        return asked === 1 ? vouched() : { ...vouched(), reconciled: false };
      },
    });
    expect(report).toMatchObject({ folders: 1, erased: 1, stopped: true });
    expect(more.filter((run) => existsSync(run.dir))).toHaveLength(1);
  });
});
