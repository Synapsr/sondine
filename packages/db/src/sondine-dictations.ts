import { sondineDictationCleanups, sondineDictationOutcomes } from "./schema/dictation";
import type { Database } from "./database";
import { int, str, strOrNull } from "./rows";

// Sondine's own dictations (ADR 056): what was said, kept a day so the
// scheduler takes it as the dictation's transcript (ADR 020) once its
// episode closes, and what was pasted when a cleanup changed it (ADR 064). Only dictations made while Sondine listened come here.

export type SondineDictationOutcome = (typeof sondineDictationOutcomes)[number];
export type SondineDictationCleanup = (typeof sondineDictationCleanups)[number];

/** How long a delivered text is kept: by then its episode has its transcript. */
export const SONDINE_DICTATION_KEEP_MS = 24 * 3_600_000;

export interface SondineDictationInput {
  readonly uid: string;
  readonly startedWallMs: number;
  readonly endedWallMs: number;
  readonly engineText: string;
  /** What was said: the engine's text with the Vocabulary, the episode's transcript. */
  readonly text: string;
  /** What was pasted when a cleanup changed it (ADR 064); null when it is `text`. */
  readonly pastedText?: string | null;
  /** What came of its cleanup; null when none was asked. */
  readonly cleanup?: SondineDictationCleanup | null;
  readonly model: string;
  readonly appBundleId: string | null;
  readonly outcome: SondineDictationOutcome;
}

export interface SondineDictation extends SondineDictationInput {
  readonly id: number;
  readonly pastedText: string | null;
  readonly cleanup: SondineDictationCleanup | null;
}

/** Records a delivered dictation, and forgets those older than a day. */
export function recordSondineDictation(
  db: Database,
  input: SondineDictationInput,
  nowMs: number,
): void {
  db.statement(
    `INSERT INTO sondine_dictations (uid, started_wall_ms, ended_wall_ms, engine_text, text,
       pasted_text, cleanup, model, app_bundle_id, outcome, created_at_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (uid) DO UPDATE SET text = excluded.text, engine_text = excluded.engine_text,
       pasted_text = excluded.pasted_text, cleanup = excluded.cleanup,
       model = excluded.model, outcome = excluded.outcome`,
  ).run(
    input.uid,
    input.startedWallMs,
    Math.max(input.startedWallMs, input.endedWallMs),
    input.engineText,
    input.text,
    input.pastedText ?? null,
    input.cleanup ?? null,
    input.model,
    input.appBundleId,
    input.outcome,
    nowMs,
  );
  pruneSondineDictations(db, nowMs);
}

/** Forgets the texts kept longer than a day; core also runs it on its own, hourly. */
export function pruneSondineDictations(db: Database, nowMs: number): number {
  return Number(
    db
      .statement("DELETE FROM sondine_dictations WHERE created_at_ms < ?")
      .run(nowMs - SONDINE_DICTATION_KEEP_MS).changes,
  );
}

/**
 * Forgets the texts and marks of dictations said over `[fromMs, toMs)`: what
 * the user deleted (an episode, a passage, a range) takes its dictations too.
 */
export function forgetSondineDictationsBetween(db: Database, fromMs: number, toMs: number): number {
  // Their marks too: nothing says a dictation was there any more.
  db.statement(
    "DELETE FROM sondine_dictation_marks WHERE ended_wall_ms >= ? AND started_wall_ms < ?",
  ).run(fromMs, toMs);
  return Number(
    db
      .statement("DELETE FROM sondine_dictations WHERE ended_wall_ms >= ? AND started_wall_ms < ?")
      .run(fromMs, toMs).changes,
  );
}

/** The dictations spoken in a window of wall time, oldest first. */
export function sondineDictationsBetween(
  db: Database,
  fromMs: number,
  toMs: number,
): SondineDictation[] {
  return db
    .statement(
      `SELECT * FROM sondine_dictations WHERE ended_wall_ms >= ? AND started_wall_ms <= ?
       ORDER BY started_wall_ms`,
    )
    .all(fromMs, toMs)
    .map((row) => ({
      id: int(row, "id"),
      uid: str(row, "uid"),
      startedWallMs: int(row, "started_wall_ms"),
      endedWallMs: int(row, "ended_wall_ms"),
      engineText: str(row, "engine_text"),
      text: str(row, "text"),
      pastedText: strOrNull(row, "pasted_text"),
      cleanup: sondineDictationCleanups.find((known) => known === row["cleanup"]) ?? null,
      model: str(row, "model"),
      appBundleId: strOrNull(row, "app_bundle_id"),
      outcome: sondineDictationOutcomes.find((known) => known === str(row, "outcome")) ?? "none",
    }));
}

/**
 * The dictations delivered, placed where the helper heard them: its `listen`
 * span of `app.sondine` under the dictation's id, from the first sample (the
 * pre-roll's) to the last. A dictation whose span is missing or still open is
 * left out: its episode is transcribed instead.
 */
export function sondineDictationsSpoken(
  db: Database,
  fromMs: number,
  toMs: number,
): { readonly startMs: number; readonly endMs: number; readonly text: string }[] {
  return db
    .statement(
      `SELECT l.started_wall_ms, l.ended_wall_ms, d.text FROM sondine_dictations d
       JOIN listens l ON l.uid = d.uid AND l.bundle_id = 'app.sondine'
       WHERE l.end_reason = 'ended' AND l.ended_wall_ms >= ? AND l.started_wall_ms <= ?
       ORDER BY l.started_wall_ms`,
    )
    .all(fromMs, toMs)
    .map((row) => ({
      startMs: int(row, "started_wall_ms"),
      endMs: int(row, "ended_wall_ms"),
      text: str(row, "text"),
    }));
}

/** Whether the text of dictation `uid` is still kept (not deleted, not a day old). */
export function sondineDictationKept(db: Database, uid: string): boolean {
  return (
    db.statement("SELECT 1 AS kept FROM sondine_dictations WHERE uid = ?").get(uid) !== undefined
  );
}

/** An episode's wall time, its end now while it is open; null when there is no such episode. */
export function episodeWallTime(
  db: Database,
  episodeId: number,
  nowMs: number,
): { readonly fromMs: number; readonly toMs: number } | null {
  const row = db
    .statement("SELECT started_at_ms, coalesce(ended_at_ms, ?) AS ended FROM episodes WHERE id = ?")
    .get(nowMs, episodeId);
  return row === undefined ? null : { fromMs: int(row, "started_at_ms"), toMs: int(row, "ended") };
}
