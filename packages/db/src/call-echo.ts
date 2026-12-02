import { transaction, type Database } from "./database";
import type { ExpiringChunk } from "./privacy-policy";
import { int, intOrNull, str, type Row } from "./rows";
import type { CallEchoDecision, PlaybackRoute } from "./schema/enums";

// A call's microphone without the far voice (ADR 055). Where the Mac played
// its sound (`output_routes`), which calls still need their microphone
// looked at (`call_echoes`), and the derived run that holds a microphone
// without the far voice: one closed run per call microphone, its samples
// numbered as the source's, its chunks exactly the source's chunks (same
// start, same length) so that whatever the source's audio becomes (expired,
// deleted, scrubbed), the derived chunk over the same samples follows.

/** Notes where the Mac plays now: closes the open stretch when the route changed, opens one. */
export function recordOutputRoute(
  db: Database,
  input: { readonly route: PlaybackRoute; readonly nowMs: number },
): void {
  transaction(db, () => {
    const open = db
      .statement(
        "SELECT id, route FROM output_routes WHERE ended_wall_ms IS NULL ORDER BY id DESC LIMIT 1",
      )
      .get();
    if (open !== undefined && str(open, "route") === input.route) return;
    db.statement(
      "UPDATE output_routes SET ended_wall_ms = max(started_wall_ms, ?) WHERE ended_wall_ms IS NULL",
    ).run(input.nowMs);
    db.statement("INSERT INTO output_routes (route, started_wall_ms) VALUES (?, ?)").run(
      input.route,
      input.nowMs,
    );
  });
}

/** Ends the open stretch: the helper that knew the route is gone, so what follows is unknown. */
export function endOutputRoute(db: Database, nowMs: number): void {
  db.statement(
    "UPDATE output_routes SET ended_wall_ms = max(started_wall_ms, ?) WHERE ended_wall_ms IS NULL",
  ).run(nowMs);
}

/**
 * Whether the Mac played through headphones over all of `[fromMs, toMs]`:
 * stretches on headphones only, with no hole between them. Anything else
 * (speakers, no record, a hole) is not sure, so the microphone is checked.
 */
export function headphonesThroughout(
  db: Database,
  span: { readonly fromMs: number; readonly toMs: number },
): boolean {
  const rows = db
    .statement(
      `SELECT route, started_wall_ms, ended_wall_ms FROM output_routes
       WHERE started_wall_ms <= :to AND coalesce(ended_wall_ms, :to) >= :from
       ORDER BY started_wall_ms, id`,
    )
    .all({ from: span.fromMs, to: span.toMs });
  let covered = span.fromMs;
  for (const row of rows) {
    if (str(row, "route") !== "headphones") return false;
    if (int(row, "started_wall_ms") > covered) return false;
    covered = Math.max(covered, intOrNull(row, "ended_wall_ms") ?? span.toMs);
  }
  return covered >= span.toMs;
}

/** A call microphone to look at: its episode as it is now, and the computer runs heard with it. */
export interface PendingCallEcho {
  readonly episodeId: number;
  readonly inputGeneration: number;
  readonly micTrackRunId: number;
  readonly startedAtMs: number;
  readonly endedAtMs: number;
}

/**
 * Closed call episodes whose microphone has no decision for the episode's
 * generation (or one made by another version of the tool), newest first:
 * only episodes that also hold the Mac's own sound.
 */
export function pendingCallEchoes(
  db: Database,
  options: { readonly toolVersion: string; readonly limit: number },
): PendingCallEcho[] {
  return db
    .statement(
      `SELECT DISTINCT e.id AS episode_id, e.input_generation, e.started_at_ms, e.ended_at_ms,
         mic.id AS mic_id
       FROM episodes e
       JOIN episode_regions mer ON mer.episode_id = e.id
       JOIN speech_regions mr ON mr.id = mer.speech_region_id
       JOIN track_runs mic ON mic.id = mr.track_run_id AND mic.source_kind = 'input'
         AND mic.derived_from_run_id IS NULL
       LEFT JOIN call_echoes ce ON ce.episode_id = e.id AND ce.mic_track_run_id = mic.id
       WHERE e.state = 'closed' AND e.context = 'call' AND e.ended_at_ms IS NOT NULL
         AND EXISTS (
           SELECT 1 FROM episode_regions oer
           JOIN speech_regions orr ON orr.id = oer.speech_region_id
           JOIN track_runs other ON other.id = orr.track_run_id
           WHERE oer.episode_id = e.id AND other.source_kind IN ('app', 'system'))
         AND (ce.episode_id IS NULL OR ce.input_generation <> e.input_generation
           OR (ce.decision = 'cancelled' AND coalesce(ce.tool_version, '') <> :version)
           OR (ce.decision = 'failed' AND coalesce(ce.tool_version, '') <> :version))
       ORDER BY e.ended_at_ms DESC, e.id DESC, mic.id
       LIMIT :limit`,
    )
    .all({ version: options.toolVersion, limit: options.limit })
    .map((row) => ({
      episodeId: int(row, "episode_id"),
      inputGeneration: int(row, "input_generation"),
      micTrackRunId: int(row, "mic_id"),
      startedAtMs: int(row, "started_at_ms"),
      endedAtMs: int(row, "ended_at_ms"),
    }));
}

/** One source chunk the canceller reads, and where its samples are on the wall clock. */
export interface SourceChunk {
  readonly sampleStart: number;
  readonly sampleCount: number;
  readonly wallMs: number;
}

/** The microphone's chunks that still hold audio over `[sampleStart, sampleEnd)`, by start. */
export function sourceChunks(
  db: Database,
  trackRunId: number,
  span: { readonly sampleStart: number; readonly sampleEnd: number },
): SourceChunk[] {
  return db
    .statement(
      `SELECT sample_start, sample_count, wall_ms FROM chunks
       WHERE track_run_id = :run AND audio_state IN ('present', 'archived')
         AND sample_start < :end AND sample_start + sample_count > :start
       ORDER BY sample_start`,
    )
    .all({ run: trackRunId, start: span.sampleStart, end: span.sampleEnd })
    .map((row) => ({
      sampleStart: int(row, "sample_start"),
      sampleCount: int(row, "sample_count"),
      wallMs: int(row, "wall_ms"),
    }));
}

/**
 * The sample of run `trackRunId` heard at `wallMs`, from the chunk clock at or
 * before it (else the run's start); null before the run started.
 */
export function sampleAtWallMs(db: Database, trackRunId: number, wallMs: number): number | null {
  const run = db
    .statement("SELECT sample_rate, started_wall_ms FROM track_runs WHERE id = ?")
    .get(trackRunId);
  if (run === undefined) return null;
  const rate = int(run, "sample_rate");
  const clock = db
    .statement(
      `SELECT sample_start, wall_ms FROM chunks WHERE track_run_id = ? AND wall_ms <= ?
       ORDER BY wall_ms DESC, sample_start DESC LIMIT 1`,
    )
    .get(trackRunId, wallMs);
  const [anchorSample, anchorMs] =
    clock === undefined
      ? [0, int(run, "started_wall_ms")]
      : [int(clock, "sample_start"), int(clock, "wall_ms")];
  if (wallMs < anchorMs) return null;
  return anchorSample + Math.round(((wallMs - anchorMs) * rate) / 1000);
}

/** A derived run's block, as written in its archive file: one source chunk's samples. */
export interface DerivedChunk {
  readonly sampleStart: number;
  readonly sampleCount: number;
  readonly wallMs: number;
  readonly byteOffset: number;
  readonly crc32: number;
}

export interface CallEchoInput {
  readonly episodeId: number;
  readonly micTrackRunId: number;
  readonly inputGeneration: number;
  readonly decision: CallEchoDecision;
  readonly checkLagMs: number | null;
  readonly checkCorrelation: number | null;
  readonly checkSpeechMs: number;
  readonly checkMs: number;
  readonly cancelledAudioMs: number;
  readonly cancelWallMs: number;
  readonly cancelCpuMs: number;
  readonly toolVersion: string | null;
  readonly nowMs: number;
  /** For `cancelled`: the derived run to create, its archive file already written. */
  readonly derived?: {
    readonly uid: string;
    readonly archiveRelPath: string;
    readonly spoolRelPath: string;
    readonly chunks: readonly DerivedChunk[];
  };
}

/**
 * Records a call microphone's decision, replacing the one it had; a
 * `cancelled` one creates its derived run (closed, `input`, numbered as the
 * source, archived chunks over the source's chunks). Returns the derived
 * runs it replaced, whose audio the caller deletes (`deleteDerivedRuns`).
 */
export function recordCallEcho(
  db: Database,
  input: CallEchoInput,
): { readonly derivedTrackRunId: number | null; readonly superseded: readonly number[] } {
  return transaction(db, () => {
    const previous = db
      .statement(
        "SELECT derived_track_run_id FROM call_echoes WHERE episode_id = ? AND mic_track_run_id = ?",
      )
      .get(input.episodeId, input.micTrackRunId);
    const superseded =
      previous === undefined || intOrNull(previous, "derived_track_run_id") === null
        ? []
        : [int(previous, "derived_track_run_id")];
    let derivedTrackRunId: number | null = null;
    if (input.decision === "cancelled") {
      const derived = input.derived;
      if (derived === undefined || derived.chunks.length === 0) {
        throw new RangeError("a cancelled microphone needs its derived chunks");
      }
      derivedTrackRunId = createDerivedRun(db, input.micTrackRunId, derived, input.nowMs);
    }
    db.statement("DELETE FROM call_echoes WHERE episode_id = ? AND mic_track_run_id = ?").run(
      input.episodeId,
      input.micTrackRunId,
    );
    db.statement(
      `INSERT INTO call_echoes (episode_id, mic_track_run_id, input_generation, decision,
         check_lag_ms, check_correlation, check_speech_ms, check_ms, derived_track_run_id,
         cancelled_audio_ms, cancel_wall_ms, cancel_cpu_ms, tool_version, made_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      input.episodeId,
      input.micTrackRunId,
      input.inputGeneration,
      input.decision,
      input.checkLagMs,
      input.checkCorrelation,
      input.checkSpeechMs,
      input.checkMs,
      derivedTrackRunId,
      input.cancelledAudioMs,
      input.cancelWallMs,
      input.cancelCpuMs,
      input.toolVersion,
      input.nowMs,
    );
    return { derivedTrackRunId, superseded };
  });
}

function createDerivedRun(
  db: Database,
  sourceRunId: number,
  derived: NonNullable<CallEchoInput["derived"]>,
  nowMs: number,
): number {
  const source = db
    .statement(
      `SELECT track_key, sample_rate, started_wall_ms, ended_wall_ms, sample_end, device_id
       FROM track_runs WHERE id = ?`,
    )
    .get(sourceRunId);
  if (source === undefined) throw new RangeError(`no track run ${sourceRunId}`);
  const last = derived.chunks.at(-1);
  const sampleEnd = last === undefined ? 0 : last.sampleStart + last.sampleCount;
  const endedWallMs =
    intOrNull(source, "ended_wall_ms") ??
    int(source, "started_wall_ms") + Math.round((sampleEnd * 1000) / int(source, "sample_rate"));
  const runId = int(
    db
      .statement(
        `INSERT INTO track_runs (uid, track_key, source_kind, device_id, sample_rate, state,
           end_reason, started_wall_ms, ended_wall_ms, sample_end, updated_at_ms,
           derived_from_run_id)
         VALUES (?, ?, 'input', ?, ?, 'closed', 'stopped', ?, ?, ?, ?, ?) RETURNING id`,
      )
      .get(
        derived.uid,
        `${str(source, "track_key")}#aec`,
        intOrNull(source, "device_id"),
        int(source, "sample_rate"),
        int(source, "started_wall_ms"),
        endedWallMs,
        sampleEnd,
        nowMs,
        sourceRunId,
      ) ?? {},
    "id",
  );
  const totalBytes = derived.chunks.reduce((sum, chunk) => sum + chunk.sampleCount * 2, 0);
  const spoolFileId = int(
    db
      .statement(
        `INSERT INTO spool_files (track_run_id, seq, rel_path, sample_start, committed_bytes,
           state, created_wall_ms, closed_wall_ms)
         VALUES (?, 1, ?, 0, ?, 'expired', ?, ?) RETURNING id`,
      )
      .get(runId, derived.spoolRelPath, totalBytes, nowMs, nowMs) ?? {},
    "id",
  );
  const chunk = db.statement(
    `INSERT INTO chunks (spool_file_id, track_run_id, byte_offset, byte_length, sample_start,
       sample_count, wall_ms, crc32, audio_state, archive_rel_path, archive_byte_offset)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'archived', ?, ?)`,
  );
  for (const block of derived.chunks) {
    chunk.run(
      spoolFileId,
      runId,
      block.byteOffset,
      block.sampleCount * 2,
      block.sampleStart,
      block.sampleCount,
      block.wallMs,
      block.crc32,
      derived.archiveRelPath,
      block.byteOffset,
    );
  }
  return runId;
}

/** For playback: each microphone run of the episode and the derived run made for its generation. */
export function derivedRunsOf(db: Database, episodeId: number): ReadonlyMap<number, number> {
  const rows = db
    .statement(
      `SELECT ce.mic_track_run_id, ce.derived_track_run_id FROM call_echoes ce
       JOIN episodes e ON e.id = ce.episode_id
       WHERE ce.episode_id = ? AND ce.decision = 'cancelled'
         AND ce.input_generation = e.input_generation`,
    )
    .all(episodeId);
  return new Map(
    rows.map((row) => [int(row, "mic_track_run_id"), int(row, "derived_track_run_id")]),
  );
}

/** The archived chunks of derived runs (the ones given, or all of them) to scrub and mark. */
function derivedArchivedChunks(
  db: Database,
  where: string,
  params: Row,
  limit: number,
): ExpiringChunk[] {
  return db
    .statement(
      `SELECT d.id, d.archive_rel_path, d.archive_byte_offset, d.byte_length, f.rel_path
       FROM chunks d
       JOIN track_runs dr ON dr.id = d.track_run_id AND dr.derived_from_run_id IS NOT NULL
       JOIN spool_files f ON f.id = d.spool_file_id
       WHERE d.audio_state = 'archived' AND d.archive_rel_path IS NOT NULL AND ${where}
       ORDER BY d.id LIMIT :limit`,
    )
    .all({ ...params, limit })
    .map((row) => ({
      chunkId: int(row, "id"),
      archiveRelPath: str(row, "archive_rel_path"),
      archiveByteOffset: int(row, "archive_byte_offset"),
      byteLength: int(row, "byte_length"),
      spoolRelPath: str(row, "rel_path"),
    }));
}

/**
 * Derived chunks whose source no longer holds audio over the same samples
 * (expired, deleted, or gone): they go the same way, at the next expiry pass.
 */
export function orphanedDerivedChunks(db: Database, limit = 2000): ExpiringChunk[] {
  return derivedArchivedChunks(
    db,
    `NOT EXISTS (
       SELECT 1 FROM chunks s
       WHERE s.track_run_id = dr.derived_from_run_id AND s.sample_start = d.sample_start
         AND s.audio_state IN ('present', 'archived'))`,
    {},
    limit,
  );
}

/** Marks `deleted` every chunk of derived runs a newer decision replaced; their ids, for the scrubber. */
export function deleteDerivedRuns(db: Database, derivedRunIds: readonly number[]): number[] {
  const mark = db.statement(
    `UPDATE chunks SET audio_state = 'deleted'
     WHERE track_run_id = ? AND audio_state IN ('present', 'archived')
       AND track_run_id IN (SELECT id FROM track_runs WHERE derived_from_run_id IS NOT NULL)
     RETURNING id`,
  );
  return derivedRunIds.flatMap((id) => mark.all(id).map((row) => int(row, "id")));
}

/**
 * Marks `deleted` the derived chunks over the same samples as the source
 * chunks just deleted, and returns their ids for the scrubber: a deletion
 * of the microphone's audio is one of its copy's too.
 */
export function markDerivedDeleted(db: Database, sourceChunkIds: readonly number[]): number[] {
  if (sourceChunkIds.length === 0) return [];
  const mark = db.statement(
    `UPDATE chunks SET audio_state = 'deleted'
     WHERE audio_state IN ('present', 'archived') AND id IN (
       SELECT d.id FROM chunks s
       JOIN track_runs dr ON dr.derived_from_run_id = s.track_run_id
       JOIN chunks d ON d.track_run_id = dr.id AND d.sample_start = s.sample_start
       WHERE s.id = ?)
     RETURNING id`,
  );
  return sourceChunkIds.flatMap((id) => mark.all(id).map((row) => int(row, "id")));
}

/** The episode's generation now; null when it is gone. */
export function episodeGeneration(db: Database, episodeId: number): number | null {
  const row = db.statement("SELECT input_generation FROM episodes WHERE id = ?").get(episodeId);
  return row === undefined ? null : int(row, "input_generation");
}

/** Where a run's chunks still hold audio (`present` or `archived`), by their first sample. */
export function liveSourceChunkStarts(db: Database, trackRunId: number): ReadonlySet<number> {
  return new Set(
    db
      .statement(
        `SELECT sample_start FROM chunks
         WHERE track_run_id = ? AND audio_state IN ('present', 'archived')`,
      )
      .all(trackRunId)
      .map((row) => int(row, "sample_start")),
  );
}
