import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { oneOf } from "./check";

/**
 * What came of a dictation's cleanup (ADR 064): `done`, its answer pasted;
 * `skipped`, nothing to clean; `deadline`, `refused` (the check before the
 * paste), `failed` or `unavailable` (no model, no consent), the raw text
 * pasted. Null when no cleanup was asked.
 */
export const sondineDictationCleanups = [
  "done",
  "skipped",
  "deadline",
  "refused",
  "failed",
  "unavailable",
] as const;

export const sondineDictationOutcomes = [
  "pasted",
  "copied",
  "secure_input",
  "refused",
  "none",
] as const;

/**
 * Dictations Sondine made itself (ADR 056), while it listened: when the user
 * spoke and what was delivered, so the scheduler takes that text as the
 * dictation's transcript (ADR 020, `app.sondine`) instead of transcribing it
 * again. Kept a day: by then their episode has its transcript. A dictation
 * made during a pause is never written here.
 */
export const sondineDictations = sqliteTable(
  "sondine_dictations",
  {
    id: integer("id").primaryKey(),
    uid: text("uid").notNull().unique(),
    startedWallMs: integer("started_wall_ms").notNull(),
    endedWallMs: integer("ended_wall_ms").notNull(),
    /** What the engine wrote, before the Vocabulary. */
    engineText: text("engine_text").notNull(),
    /** What was said: the engine's text with the Vocabulary; the episode's transcript. */
    text: text("text").notNull(),
    /** What was pasted or copied when a cleanup changed it (ADR 064); null when it is `text`. */
    pastedText: text("pasted_text"),
    cleanup: text("cleanup", { enum: sondineDictationCleanups }),
    /** The catalog artifact that transcribed it. */
    model: text("model").notNull(),
    /** The app in front when it was delivered. */
    appBundleId: text("app_bundle_id"),
    outcome: text("outcome", { enum: sondineDictationOutcomes }).notNull(),
    createdAtMs: integer("created_at_ms").notNull(),
  },
  (t) => [
    index("sondine_dictations_started_idx").on(t.startedWallMs),
    check("sondine_dictations_outcome_check", oneOf(t.outcome, sondineDictationOutcomes)),
    check("sondine_dictations_span_check", sql`${t.endedWallMs} >= ${t.startedWallMs}`),
    check("sondine_dictations_text_check", sql`length(${t.text}) <= 100000`),
    check("sondine_dictations_pasted_check", sql`length(${t.pastedText}) <= 100000`),
    check("sondine_dictations_cleanup_check", oneOf(t.cleanup, sondineDictationCleanups)),
  ],
);

/**
 * Every dictation Sondine keeps (ADR 056, amended 2026-12-10), for good
 * while its episode lasts, never what was said: its own span, so the history
 * shows it as one row even when its episode holds others said close by;
 * whether it was cancelled after speech was heard (« Annulée »); the app its
 * text went to; what was pasted when a cleanup changed it (ADR 064); and whether it was said during a pause, its audio then a run of its own (the helper's
 * file for it, kept as an imported recording is, `phone:<uid>`), not the
 * spool's.
 */
export const sondineDictationMarks = sqliteTable(
  "sondine_dictation_marks",
  {
    id: integer("id").primaryKey(),
    uid: text("uid").notNull().unique(),
    startedWallMs: integer("started_wall_ms").notNull(),
    endedWallMs: integer("ended_wall_ms").notNull(),
    cancelled: integer("cancelled", { mode: "boolean" }).notNull(),
    paused: integer("paused", { mode: "boolean" }).notNull(),
    /** The app in front when its text was delivered: where it went; null when none was. */
    appBundleId: text("app_bundle_id"),
    /**
     * What was pasted when a cleanup changed what was said (ADR 064), shown
     * in « Dictées » beside the transcript; null otherwise. Deleted with the
     * mark, as the transcript is (an episode, a passage, a range).
     */
    pastedText: text("pasted_text"),
    createdAtMs: integer("created_at_ms").notNull(),
  },
  (t) => [
    index("sondine_dictation_marks_started_idx").on(t.startedWallMs),
    check("sondine_dictation_marks_span_check", sql`${t.endedWallMs} >= ${t.startedWallMs}`),
    check("sondine_dictation_marks_pasted_check", sql`length(${t.pastedText}) <= 100000`),
  ],
);
