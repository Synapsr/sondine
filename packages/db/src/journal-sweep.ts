import type { Database } from "./database";
import { journalEpisodeSql } from "./journal-input";
import { int, str } from "./rows";

// The user's one sort of every commitment by their Claude (Téo, 2026-12-03:
// « un tri unique par Claude de tous ses engagements depuis le début »):
// every conversation since the journal's first is written again by Claude,
// never on its own, only when the user starts it. Kept in the settings so it
// survives a restart, and can be paused and resumed.

export interface JournalSweepRow {
  /** From the first conversation the journal wrote. */
  readonly fromMs: number;
  /** When the user started it: conversations written by Claude since are done. */
  readonly startedAtMs: number;
  readonly paused: boolean;
  /** « Réessayer »: failures before this time no longer count (`startedAtMs` until then). */
  readonly retryFromMs: number;
  /**
   * When nothing was left of it: from then on it no longer reaches back
   * past the usual horizons, though its result shows until « Fermer ».
   */
  readonly finishedAtMs: number | null;
}

const KEY = "journal.sweep";

export function journalSweep(db: Database): JournalSweepRow | null {
  const row = db.statement("SELECT value FROM settings WHERE key = ?").get(KEY);
  if (row === undefined) return null;
  const value: unknown = JSON.parse(str(row, "value"));
  if (typeof value !== "object" || value === null) return null;
  const fromMs = "fromMs" in value ? value.fromMs : undefined;
  const startedAtMs = "startedAtMs" in value ? value.startedAtMs : undefined;
  const paused = "paused" in value ? value.paused : undefined;
  const retryFromMs = "retryFromMs" in value ? value.retryFromMs : undefined;
  const finishedAtMs = "finishedAtMs" in value ? value.finishedAtMs : undefined;
  if (typeof fromMs !== "number" || typeof startedAtMs !== "number") return null;
  return {
    fromMs,
    startedAtMs,
    paused: paused === true,
    retryFromMs: typeof retryFromMs === "number" ? retryFromMs : startedAtMs,
    finishedAtMs: typeof finishedAtMs === "number" ? finishedAtMs : null,
  };
}

/** Starts, pauses or resumes the sort; null ends it. */
export function setJournalSweep(db: Database, sweep: JournalSweepRow | null, nowMs: number): void {
  if (sweep === null) {
    db.statement("DELETE FROM settings WHERE key = ?").run(KEY);
    return;
  }
  db.statement(
    `INSERT INTO settings (key, value, updated_at_ms) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at_ms = excluded.updated_at_ms`,
  ).run(KEY, JSON.stringify(sweep), nowMs);
}

/** The first conversation the journal wrote, by when it started; null when it wrote none. */
export function journalFirstMs(db: Database): number | null {
  const row = db
    .statement(
      `SELECT min(e.started_at_ms) AS first FROM journal_runs r JOIN episodes e ON e.id = r.episode_id
       WHERE r.status = 'published'`,
    )
    .get();
  const first = row?.["first"];
  return typeof first === "number" ? first : null;
}

/** A run's key is the prompt's version, or ends with it (see `journal.ts`). */
const sameKey = `(r.config_key = :key OR r.config_key LIKE '%|' || :key)`;

/**
 * Done for the sort: a journal of this key published since it started,
 * written by the user's Claude itself, never by this Mac in its place.
 */
const sortedByClaude = `EXISTS (SELECT 1 FROM journal_runs r
  WHERE r.episode_id = e.id AND r.status = 'published' AND r.stale = 0 AND ${sameKey}
    AND r.started_at_ms >= :started
    AND json_extract(r.metrics, '$.writer') = 'claude'
    AND coalesce(json_extract(r.metrics, '$.fallback'), 0) = 0)`;

/** Failed for the sort: as many failures on its transcript since « Réessayer » as the queue allows. */
const sortFailed = `(SELECT count(*) FROM journal_runs r
  JOIN episode_analysis ea ON ea.episode_id = e.id AND ea.stage = 'asr'
  WHERE r.episode_id = e.id AND r.status = 'failed' AND ${sameKey}
    AND r.asr_run_id = ea.run_id AND r.started_at_ms >= :retry) >= :maxFailures`;

const inSort = `e.started_at_ms >= :from AND e.started_at_ms < :started AND ${journalEpisodeSql}`;

const sortParams = (sweep: JournalSweepRow, configKey: string, maxFailures: number) => ({
  from: sweep.fromMs,
  started: sweep.startedAtMs,
  retry: sweep.retryFromMs,
  key: configKey,
  maxFailures,
});

/** The next conversation the sort writes again, newest first; null when none is left to try. */
export function nextJournalSweepEpisode(
  db: Database,
  sweep: JournalSweepRow,
  configKey: string,
  maxFailures: number,
): number | null {
  const row = db
    .statement(
      `SELECT e.id FROM episodes e WHERE ${inSort}
         AND NOT ${sortedByClaude} AND NOT ${sortFailed}
       ORDER BY e.started_at_ms DESC, e.id DESC LIMIT 1`,
    )
    .get(sortParams(sweep, configKey, maxFailures));
  return row === undefined ? null : int(row, "id");
}

/** The sort's conversations, those Claude wrote again, and those that failed. */
export function journalSweepProgress(
  db: Database,
  sweep: JournalSweepRow,
  configKey: string,
  maxFailures: number,
): { readonly total: number; readonly done: number; readonly failed: number } {
  const row = db
    .statement(
      `SELECT count(*) AS total,
         coalesce(sum(CASE WHEN ${sortedByClaude} THEN 1 ELSE 0 END), 0) AS done,
         coalesce(sum(CASE WHEN NOT ${sortedByClaude} AND ${sortFailed} THEN 1 ELSE 0 END), 0) AS failed
       FROM episodes e WHERE ${inSort}`,
    )
    .get(sortParams(sweep, configKey, maxFailures));
  return {
    total: row === undefined ? 0 : int(row, "total"),
    done: row === undefined ? 0 : int(row, "done"),
    failed: row === undefined ? 0 : int(row, "failed"),
  };
}

const REWRITES_KEY = "journal.rewrites";

/**
 * When Claude last started writing again a journal this Mac wrote in its
 * place, within the last hour: kept so a restart does not reset the cap.
 */
export function journalRewrites(db: Database, nowMs: number): number[] {
  const row = db.statement("SELECT value FROM settings WHERE key = ?").get(REWRITES_KEY);
  if (row === undefined) return [];
  const value: unknown = JSON.parse(str(row, "value"));
  if (!Array.isArray(value)) return [];
  return value.filter(
    (at): at is number => typeof at === "number" && at > nowMs - 3_600_000 && at <= nowMs,
  );
}

/** One more rewrite started now; the older than an hour are dropped. */
export function noteJournalRewrite(db: Database, nowMs: number): void {
  const kept = [...journalRewrites(db, nowMs), nowMs];
  db.statement(
    `INSERT INTO settings (key, value, updated_at_ms) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at_ms = excluded.updated_at_ms`,
  ).run(REWRITES_KEY, JSON.stringify(kept), nowMs);
}
