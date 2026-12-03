import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { oneOf } from "./check";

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
    /** What was pasted or copied. */
    text: text("text").notNull(),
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
  ],
);
