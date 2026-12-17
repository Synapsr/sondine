import type { Database } from "./database";
import { str } from "./rows";

// A compute server's trouble (ADR 040), kept across restarts of core: the
// episodes its engine failed on since it last transcribed anything, its
// pauses in a row, and the pause it is in. Without it, a core started again
// during an outage sends at once, counts the next failure against an episode
// again, and starts its pace from the shortest wait.

export interface RemoteTrouble {
  /** Episodes whose job the server's engine failed on since it last transcribed. */
  readonly failedEpisodes: readonly number[];
  /** Pauses in a row since the server last transcribed. */
  readonly pauses: number;
  /** The server's jobs wait until then, for this reason; null while they may run. */
  readonly pause: { readonly untilMs: number; readonly reason: string } | null;
}

export const NO_REMOTE_TROUBLE: RemoteTrouble = { failedEpisodes: [], pauses: 0, pause: null };

const KEY = "analysis.remoteTrouble";

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

export function remoteTrouble(db: Database): RemoteTrouble {
  const row = db.statement("SELECT value FROM settings WHERE key = ?").get(KEY);
  if (row === undefined) return NO_REMOTE_TROUBLE;
  try {
    const value: unknown = JSON.parse(str(row, "value"));
    if (typeof value !== "object" || value === null) return NO_REMOTE_TROUBLE;
    const stored = value as Record<string, unknown>;
    const episodes = Array.isArray(stored["failedEpisodes"]) ? stored["failedEpisodes"] : [];
    const pause = stored["pause"];
    const paused =
      typeof pause === "object" && pause !== null ? (pause as Record<string, unknown>) : null;
    return {
      failedEpisodes: episodes.filter(isCount).slice(-64),
      pauses: isCount(stored["pauses"]) ? stored["pauses"] : 0,
      pause:
        paused !== null && isCount(paused["untilMs"]) && typeof paused["reason"] === "string"
          ? { untilMs: paused["untilMs"], reason: paused["reason"] }
          : null,
    };
  } catch {
    return NO_REMOTE_TROUBLE;
  }
}

export function setRemoteTrouble(db: Database, trouble: RemoteTrouble, nowMs: number): void {
  db.statement(
    `INSERT INTO settings (key, value, updated_at_ms) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at_ms = excluded.updated_at_ms`,
  ).run(
    KEY,
    JSON.stringify({ ...trouble, failedEpisodes: trouble.failedEpisodes.slice(-64) }),
    nowMs,
  );
}
