import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";
import { trackRuns } from "./capture";
import { oneOf } from "./check";
import { callEchoDecisions } from "./enums";
import { episodes } from "./episodes";

/**
 * A call's microphone, once the call ended (ADR 055): one row per call
 * episode and microphone run, for the episode's generation it was made for.
 * The check's numbers (the envelope correlator's lag and correlation over
 * the stretches it judged) and, when the far voice was taken out, the derived
 * run playback reads instead of the microphone, and what it cost. Numbers
 * only; deleting the episode deletes the row, and the derived run's audio
 * goes with its source's.
 */
export const callEchoes = sqliteTable(
  "call_echoes",
  {
    episodeId: integer("episode_id")
      .notNull()
      .references(() => episodes.id, { onDelete: "cascade" }),
    micTrackRunId: integer("mic_track_run_id")
      .notNull()
      .references(() => trackRuns.id),
    /** The episode's `input_generation` it was made for: another one is made again. */
    inputGeneration: integer("input_generation").notNull(),
    decision: text("decision", { enum: callEchoDecisions }).notNull(),
    /** The leak the check found (ms after the tap), or null when none stood out or it did not run. */
    checkLagMs: integer("check_lag_ms"),
    checkCorrelation: real("check_correlation"),
    /** The far voice's speech the check judged, ms. */
    checkSpeechMs: integer("check_speech_ms").notNull().default(0),
    checkMs: integer("check_ms").notNull().default(0),
    derivedTrackRunId: integer("derived_track_run_id").references(() => trackRuns.id),
    /** Audio through the canceller, and the time it took (wall and the tool's CPU). */
    cancelledAudioMs: integer("cancelled_audio_ms").notNull().default(0),
    cancelWallMs: integer("cancel_wall_ms").notNull().default(0),
    cancelCpuMs: integer("cancel_cpu_ms").notNull().default(0),
    /** The tool's version (`sondine-aec version`); another one cancels again. */
    toolVersion: text("tool_version"),
    madeAtMs: integer("made_at_ms").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.episodeId, t.micTrackRunId] }),
    index("call_echoes_derived_idx").on(t.derivedTrackRunId),
    check("call_echoes_decision_check", oneOf(t.decision, callEchoDecisions)),
    check(
      "call_echoes_derived_check",
      sql`(${t.decision} = 'cancelled') = (${t.derivedTrackRunId} is not null)`,
    ),
  ],
);
