import { importRecording, type ImportedChunk } from "./audio-import";
import { upsertApp } from "./capture-import";
import { transaction, type Database } from "./database";
import { SONDINE_DICTATION_APP } from "./dictation-apps";
import { int, str } from "./rows";

// What Sondine keeps of each of its dictations beyond its text (ADR 056,
// amended 2026-12-10): its own span, cancelled or not, said during a pause or
// not; and what was pasted when a cleanup changed what was said (ADR 064).
// What was said is `sondine_dictations`', kept a day, then the episode's
// transcript.

export interface SondineDictationMark {
  readonly uid: string;
  readonly startedWallMs: number;
  readonly endedWallMs: number;
  /** Cancelled after speech was heard: kept, shown « Annulée ». */
  readonly cancelled: boolean;
  /** Said during a pause: its audio is a run of its own, not the spool's. */
  readonly paused: boolean;
  /** Where its text went, by bundle ID; null when it went nowhere (cancelled) or none was in front. */
  readonly appBundleId: string | null;
  /** What was pasted when a cleanup changed what was said (ADR 064); null otherwise. */
  readonly pastedText?: string | null;
}

/**
 * Records a kept dictation's mark. The same dictation again (its delivery,
 * after a pause kept it at its end) adds only the app its text went to and
 * what was pasted.
 */
export function markSondineDictation(
  db: Database,
  mark: SondineDictationMark,
  nowMs: number,
): void {
  db.statement(
    `INSERT INTO sondine_dictation_marks (uid, started_wall_ms, ended_wall_ms, cancelled, paused,
       app_bundle_id, pasted_text, created_at_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (uid) DO UPDATE SET app_bundle_id = coalesce(excluded.app_bundle_id, app_bundle_id),
       pasted_text = coalesce(excluded.pasted_text, pasted_text)`,
  ).run(
    mark.uid,
    mark.startedWallMs,
    Math.max(mark.startedWallMs, mark.endedWallMs),
    mark.cancelled ? 1 : 0,
    mark.paused ? 1 : 0,
    mark.appBundleId,
    mark.pastedText ?? null,
    nowMs,
  );
}

export interface PausedDictationInput {
  /** The dictation's id: its run's too. */
  readonly uid: string;
  readonly sampleRate: number;
  readonly sampleCount: number;
  /** When its first sample was heard. */
  readonly startedWallMs: number;
  readonly archiveRelPath: string;
  readonly spoolRelPath: string;
  readonly chunks: readonly ImportedChunk[];
  readonly cancelled: boolean;
  readonly nowMs: number;
}

/**
 * Keeps a dictation made during a pause: its file becomes a run of its own
 * and a closed `dictation` episode of Sondine's, queued for its transcript
 * (the text delivered, while `sondine_dictations` has it), and its mark.
 * Null when the user deleted that time meanwhile (« Effacer les N dernières
 * minutes »): nothing of it comes back.
 */
export function keepPausedDictation(
  db: Database,
  input: PausedDictationInput,
): { readonly episodeId: number; readonly trackRunId: number } | null {
  const endedWallMs =
    input.startedWallMs + Math.round((input.sampleCount * 1000) / input.sampleRate);
  return transaction(db, () => {
    const forgotten = db
      .statement(
        `SELECT 1 AS hit FROM deleted_ranges
         WHERE scope = 'all' AND wall_start_ms < ? AND wall_end_ms > ? LIMIT 1`,
      )
      .get(endedWallMs, input.startedWallMs);
    if (forgotten !== undefined) return null;
    const { appId } = upsertApp(db, {
      bundleId: SONDINE_DICTATION_APP,
      name: "Sondine",
      seenAtMs: input.nowMs,
    });
    const kept = importRecording(db, {
      uid: input.uid,
      fileName: "",
      sampleRate: input.sampleRate,
      sampleCount: input.sampleCount,
      startedWallMs: input.startedWallMs,
      archiveRelPath: input.archiveRelPath,
      spoolRelPath: input.spoolRelPath,
      chunks: input.chunks,
      nowMs: input.nowMs,
      dictation: { appId },
    });
    markSondineDictation(
      db,
      {
        uid: input.uid,
        startedWallMs: input.startedWallMs,
        endedWallMs,
        cancelled: input.cancelled,
        paused: true,
        appBundleId: null,
      },
      input.nowMs,
    );
    return kept;
  });
}

/**
 * A dictation kept during a pause, as its episode's transcript: the text
 * delivered over its whole run. Null for any other episode, or once its text
 * is no longer kept (a day).
 */
export function pausedDictationText(
  db: Database,
  episodeId: number,
): {
  readonly trackRunId: number;
  readonly trackKey: string;
  readonly sampleEnd: number;
  readonly startedWallMs: number;
  readonly endedWallMs: number;
  readonly text: string;
} | null {
  const row = db
    .statement(
      `SELECT t.id, t.track_key, t.sample_end, t.started_wall_ms, t.ended_wall_ms, d.text
       FROM episodes e
       JOIN episode_regions er ON er.episode_id = e.id
       JOIN speech_regions r ON r.id = er.speech_region_id
       JOIN track_runs t ON t.id = r.track_run_id AND t.source_kind = 'phone'
       JOIN sondine_dictation_marks k ON k.paused = 1 AND t.track_key = 'phone:' || k.uid
       JOIN sondine_dictations d ON d.uid = k.uid
       WHERE e.id = ? AND e.context = 'dictation'`,
    )
    .get(episodeId);
  if (row === undefined || str(row, "text") === "") return null;
  return {
    trackRunId: int(row, "id"),
    trackKey: str(row, "track_key"),
    sampleEnd: int(row, "sample_end"),
    startedWallMs: int(row, "started_wall_ms"),
    endedWallMs: int(row, "ended_wall_ms"),
    text: str(row, "text"),
  };
}
