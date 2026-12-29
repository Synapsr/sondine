import { readdirSync, rmdirSync, unlinkSync, type Dirent } from "node:fs";
import { join } from "node:path";
import type { Database } from "@sondine/db";
import { isMissing } from "../audio/pcm-io";
import type { ReconciliationState } from "../capture/capture-importer";
import { runCovered } from "../capture/spool-reconciler";
import type { RetentionLayout } from "./layout";

// The folders of runs whose audio is gone (ADR 016, amended 2026-12-29). Once
// every spool file of a run is expired, its folder holds only manifests: the
// database has its chunks, gaps and regions, and what else they held (the
// level envelopes) nobody reads. Without them the spool's folders do not grow
// with history, for the helper's recovery, core's reconciliation and
// retention's own startup walk. The walk starts from the disk: a run the
// database keeps for ever costs nothing once its folder is gone.

/** A run ended this long ago is out of `accountForClosedRun`'s reach (24 h, architecture §3). */
export const SPENT_RUN_AGE_MS = 24 * 60 * 60 * 1_000;

const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MANIFEST = /^\d{4,}\.jsonl$/;

/** Why a run folder stays. */
export type SpentRunHold =
  | "unknown_run"
  | "not_closed"
  | "recent"
  | "no_spool_file"
  | "file_not_expired"
  | "uncovered"
  | "other_entry"
  | "live"
  | "problem";

export interface SpentRunsInput {
  readonly nowMs: number;
  /** Read before each folder: what the last spool reconciliation vouches for. */
  readonly reconciliation: () => ReconciliationState;
  /** How long a step may run before it hands the loop back. */
  readonly sliceMs?: number;
  /** Crash tests: called before each file or folder is removed; throwing stops there. */
  readonly beforeRemove?: (path: string) => void;
}

export interface SpentRunsReport {
  /** Run folders looked at. */
  readonly folders: number;
  /** Folders removed, and the manifests in them. */
  readonly erased: number;
  readonly manifests: number;
  /** The walk stopped because reconciliation no longer vouched for the spool. */
  readonly stopped: boolean;
  readonly held: Readonly<Partial<Record<SpentRunHold, number>>>;
  /** The longest step between two yields. */
  readonly longestStepMs: number;
}

interface RunRow {
  readonly id: number;
  readonly state: string;
  readonly endedWallMs: number | null;
  readonly sampleEnd: number | null;
  readonly files: number;
  readonly unexpired: number;
}

function listing(path: string): Dirent[] {
  try {
    return readdirSync(path, { withFileTypes: true });
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
}

/** Why the run's folder stays, from the database and the reconciliation; null when it may go. */
function holdOf(
  db: Database,
  uid: string,
  input: SpentRunsInput,
  reconciliation: ReconciliationState,
): SpentRunHold | null {
  const row = db
    .statement(
      `SELECT t.id AS id, t.state AS state, t.ended_wall_ms AS endedWallMs, t.sample_end AS sampleEnd,
              count(f.id) AS files, coalesce(sum(f.state <> 'expired'), 0) AS unexpired
         FROM track_runs t LEFT JOIN spool_files f ON f.track_run_id = t.id
        WHERE t.uid = ? GROUP BY t.id`,
    )
    .get(uid) as RunRow | undefined;
  // `reconcileSpool` may still import a folder the database does not know.
  if (row === undefined) return "unknown_run";
  if (row.state !== "closed" || row.sampleEnd === null || row.endedWallMs === null) {
    return "not_closed";
  }
  if (row.endedWallMs > input.nowMs - SPENT_RUN_AGE_MS) return "recent";
  if (row.files === 0) return "no_spool_file";
  if (row.unexpired > 0) return "file_not_expired";
  if (reconciliation.liveRuns.has(uid)) return "live";
  if (reconciliation.problemRuns.has(uid)) return "problem";
  // A clock set back would bring the run within `accountForClosedRun`'s day
  // again: it reads manifests only for a run with a hole, and this one has none.
  if (!runCovered(db, row.id, row.sampleEnd)) return "uncovered";
  return null;
}

/**
 * Removes the folders of spent runs, a slice at a time: it yields whenever a
 * step ran `sliceMs`, and returns the report. A folder half removed by a crash
 * holds only manifests, or nothing: the next pass finishes it. Track folders
 * stay (a writer may open a run in one at any time).
 */
export function* eraseSpentRuns(
  db: Database,
  layout: RetentionLayout,
  input: SpentRunsInput,
): Generator<void, SpentRunsReport, void> {
  const sliceMs = input.sliceMs ?? 10;
  const held: Partial<Record<SpentRunHold, number>> = {};
  const counts = { folders: 0, erased: 0, manifests: 0 };
  let stopped = false;
  let longestStepMs = 0;
  let stepStart = performance.now();
  const hold = (reason: SpentRunHold) => {
    held[reason] = (held[reason] ?? 0) + 1;
  };

  const spoolRoot = join(layout.dataDir, layout.spoolDir);
  walk: for (const track of listing(spoolRoot)) {
    if (!track.isDirectory() || track.name.startsWith(".")) continue;
    const trackPath = join(spoolRoot, track.name);
    for (const run of listing(trackPath)) {
      if (!run.isDirectory() || !RUN_ID.test(run.name)) continue;
      const elapsed = performance.now() - stepStart;
      if (elapsed >= sliceMs) {
        longestStepMs = Math.max(longestStepMs, elapsed);
        yield;
        stepStart = performance.now();
      }
      const reconciliation = input.reconciliation();
      // The helper restarted, or a problem could not be pinned to its run.
      if (!reconciliation.reconciled) {
        stopped = true;
        break walk;
      }
      counts.folders += 1;
      const reason = holdOf(db, run.name, input, reconciliation);
      if (reason !== null) {
        hold(reason);
        continue;
      }
      const runPath = join(trackPath, run.name);
      const entries = listing(runPath);
      if (entries.some((entry) => !entry.isFile() || !MANIFEST.test(entry.name))) {
        hold("other_entry");
        continue;
      }
      for (const entry of entries) {
        const path = join(runPath, entry.name);
        input.beforeRemove?.(path);
        try {
          unlinkSync(path);
          counts.manifests += 1;
        } catch (error) {
          if (!isMissing(error)) throw error;
        }
      }
      input.beforeRemove?.(runPath);
      try {
        rmdirSync(runPath);
        counts.erased += 1;
      } catch (error) {
        // Something came in meanwhile: it stays, and the next pass looks again.
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOTEMPTY" || code === "EEXIST") hold("other_entry");
        else if (!isMissing(error)) throw error;
      }
    }
  }
  longestStepMs = Math.max(longestStepMs, performance.now() - stepStart);
  return { ...counts, stopped, held, longestStepMs: Math.round(longestStepMs * 10) / 10 };
}
