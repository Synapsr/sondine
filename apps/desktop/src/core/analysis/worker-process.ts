import { execFile } from "node:child_process";
import {
  killStaleWorker,
  stopWorkerProcesses,
  type StaleWorkerOutcome,
  type StopWorkersReport,
} from "@sondine/engines";

// The final pass's workers as OS processes: core records the pid on the
// attempt, samples its resident memory, and at startup stops every process
// running one of our worker binaries (speech.cpp's, DiCoW's and
// sondine-readable, ADR 067, and near-live text's, ADR 068: only core spawns them, so any left is an
// orphan), then kills one an attempt recorded, but only while that pid still
// runs one of them as a worker (pids are reused).

export interface WorkerProcessTools {
  /** Stops every process running one of our worker binaries: SIGTERM, then SIGKILL. */
  stopAll(): Promise<StopWorkersReport>;
  /** Kills a worker an earlier core recorded, only while it still runs one of our workers. */
  reap(pid: number): Promise<StaleWorkerOutcome>;
  /** Resident memory of `pid` in bytes, or null when it is gone. */
  residentBytes(pid: number): Promise<number | null>;
}

function residentBytes(pid: number): Promise<number | null> {
  return new Promise((resolve) => {
    execFile(
      "/bin/ps",
      ["-o", "rss=", "-p", String(pid)],
      { timeout: 2_000, encoding: "utf8" },
      (error, stdout) => {
        const kib = error === null ? Number.parseInt(stdout.trim(), 10) : Number.NaN;
        resolve(Number.isFinite(kib) ? kib * 1024 : null);
      },
    );
  });
}

/**
 * Without a worker binary nothing can prove a process is our worker, so none
 * is killed (and none can be spawned either).
 */
export function workerProcessTools(binaries: readonly (string | null)[]): WorkerProcessTools {
  const executables = binaries.filter((binary): binary is string => binary !== null);
  return {
    stopAll: async () => {
      const reports = await Promise.all(executables.map((binary) => stopWorkerProcesses(binary)));
      return {
        stopped: reports.flatMap((report) => report.stopped),
        survivors: reports.flatMap((report) => report.survivors),
      };
    },
    reap: async (pid) => {
      for (const binary of executables) {
        const outcome = await killStaleWorker(pid, binary);
        if (outcome !== "other-process") return outcome;
      }
      return "other-process";
    },
    residentBytes,
  };
}
