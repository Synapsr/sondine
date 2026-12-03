import type { Database } from "./database";
import { str } from "./rows";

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
  if (typeof fromMs !== "number" || typeof startedAtMs !== "number") return null;
  return { fromMs, startedAtMs, paused: paused === true };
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
