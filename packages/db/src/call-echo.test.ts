import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prepareExportCopy } from "./backup";
import {
  derivedRunsOf,
  endOutputRoute,
  headphonesThroughout,
  orphanedDerivedChunks,
  pendingCallEchoes,
  recordCallEcho,
  recordOutputRoute,
  sampleAtWallMs,
  type CallEchoInput,
} from "./call-echo";
import { openDatabase } from "./database";
import { deleteEpisode, deletedChunks } from "./delete-episode";
import { bumpInputGeneration } from "./publish";
import { archivedAudioBytes } from "./privacy-policy";
import { trackAudioRows } from "./retention";
import { at, seedEpisode, seedTrackRun, t0, tempDatabase, type TempDatabase } from "./test-helpers";

// A call's microphone without the far voice (ADR 055), as the database keeps
// it: where the Mac played, which calls wait, and the derived run whose
// chunks are its source's. No audio here: rows only.

let temp: TempDatabase;
beforeEach(() => {
  temp = tempDatabase();
});
afterEach(() => temp.cleanup());

/** Archived 2 s chunks over `[0, seconds)` of a run, in one archive file. */
function archive(trackRunId: number, seconds: number, path = `archive/x/${trackRunId}/0001.pcm`) {
  const file = Number(
    temp.db
      .statement(
        `INSERT INTO spool_files (track_run_id, seq, rel_path, sample_start, committed_bytes, state,
           created_wall_ms, closed_wall_ms)
         VALUES (?, 1, ?, 0, ?, 'expired', ?, ?) RETURNING id`,
      )
      .get(trackRunId, path.replace("archive/", "spool/"), at(seconds) * 2, t0, t0)?.["id"],
  );
  for (let start = 0; start < seconds; start += 2) {
    temp.db
      .statement(
        `INSERT INTO chunks (spool_file_id, track_run_id, byte_offset, byte_length, sample_start,
           sample_count, wall_ms, crc32, audio_state, archive_rel_path, archive_byte_offset)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'archived', ?, ?)`,
      )
      .run(
        file,
        trackRunId,
        at(start) * 2,
        at(2) * 2,
        at(start),
        at(2),
        t0 + start * 1000,
        path,
        at(start) * 2,
      );
  }
}

/** A closed call: the microphone's regions, and a tap's run holding one region of the episode. */
function seedCall(seconds = 30) {
  const seeded = seedEpisode(temp.db, [[2, seconds - 2]]);
  temp.db.statement("UPDATE episodes SET context = 'call' WHERE id = ?").run(seeded.episodeId);
  const tap = Number(
    temp.db
      .statement(
        `INSERT INTO track_runs (uid, track_key, source_kind, sample_rate, state, end_reason,
           started_wall_ms, ended_wall_ms, sample_end, updated_at_ms)
         VALUES ('tap', 'app:com.apple.avconferenced', 'app', 16000, 'closed', 'stopped', ?, ?, ?, ?)
         RETURNING id`,
      )
      .get(t0, t0 + seconds * 1000, at(seconds), t0)?.["id"],
  );
  const region = Number(
    temp.db
      .statement(
        `INSERT INTO speech_regions (track_run_id, sample_start, sample_end, wall_start_ms,
           wall_end_ms, state, end_reason, vad_version)
         VALUES (?, ?, ?, ?, ?, 'closed', 'silence', 'test') RETURNING id`,
      )
      .get(tap, at(3), at(9), t0 + 3000, t0 + 9000)?.["id"],
  );
  temp.db
    .statement(
      `INSERT INTO episode_regions (episode_id, speech_region_id, grouping_version, slice_sample_start)
       VALUES (?, ?, 'g1', ?)`,
    )
    .run(seeded.episodeId, region, at(3));
  archive(seeded.trackRunId, seconds);
  return { ...seeded, tap };
}

const decision = (
  call: { episodeId: number; trackRunId: number },
  overrides: Partial<CallEchoInput> = {},
): CallEchoInput => ({
  episodeId: call.episodeId,
  micTrackRunId: call.trackRunId,
  inputGeneration: 1,
  decision: "no_leak",
  checkLagMs: null,
  checkCorrelation: null,
  checkSpeechMs: 30_000,
  checkMs: 40,
  cancelledAudioMs: 0,
  cancelWallMs: 0,
  cancelCpuMs: 0,
  toolVersion: "1",
  nowMs: t0,
  ...overrides,
});

/** The derived run's chunks, as the canceller wrote them: one per source chunk. */
const derivedChunks = (seconds: number) =>
  Array.from({ length: seconds / 2 }, (_, k) => ({
    sampleStart: at(2 * k),
    sampleCount: at(2),
    wallMs: t0 + 2000 * k,
    byteOffset: at(2 * k) * 2,
    crc32: 0,
  }));

const cancelled = (call: { episodeId: number; trackRunId: number }, uid = "copy-1") =>
  decision(call, {
    decision: "cancelled",
    checkLagMs: 15,
    checkCorrelation: 0.9,
    cancelledAudioMs: 30_000,
    derived: {
      uid,
      archiveRelPath: `archive/aec/${uid}/0001.pcm`,
      spoolRelPath: `spool/aec/${uid}/0001.pcm`,
      chunks: derivedChunks(30),
    },
  });

describe("where the Mac played", () => {
  it("knows a call heard through headphones from end to end, and nothing less", () => {
    const span = { fromMs: t0 + 10_000, toMs: t0 + 20_000 };
    expect(headphonesThroughout(temp.db, span)).toBe(false);
    recordOutputRoute(temp.db, { route: "headphones", nowMs: t0 });
    recordOutputRoute(temp.db, { route: "headphones", nowMs: t0 + 5_000 });
    expect(temp.db.statement("SELECT count(*) AS n FROM output_routes").get()?.["n"]).toBe(1);
    // The open stretch runs on: it covers the call.
    expect(headphonesThroughout(temp.db, span)).toBe(true);
    // Speakers for a moment in the middle: not throughout.
    recordOutputRoute(temp.db, { route: "speakers", nowMs: t0 + 15_000 });
    recordOutputRoute(temp.db, { route: "headphones", nowMs: t0 + 16_000 });
    expect(headphonesThroughout(temp.db, span)).toBe(false);
    expect(headphonesThroughout(temp.db, { fromMs: t0 + 17_000, toMs: t0 + 30_000 })).toBe(true);
    // A helper gone: what followed is unknown, so a later call is not covered.
    endOutputRoute(temp.db, t0 + 40_000);
    expect(headphonesThroughout(temp.db, { fromMs: t0 + 35_000, toMs: t0 + 50_000 })).toBe(false);
  });
});

describe("the calls waiting for their microphone", () => {
  it("lists a closed call's microphone until it has a decision for its generation", () => {
    const call = seedCall();
    // An in-person episode with the same kind of microphone is never listed.
    seedEpisode(temp.db, [[40, 50]], seedTrackRun(temp.db, t0 + 40_000));
    expect(pendingCallEchoes(temp.db, { toolVersion: "1", limit: 10 })).toEqual([
      {
        episodeId: call.episodeId,
        inputGeneration: 1,
        micTrackRunId: call.trackRunId,
        startedAtMs: t0 + 2000,
        endedAtMs: t0 + 28_000,
      },
    ]);
    recordCallEcho(temp.db, decision(call));
    expect(pendingCallEchoes(temp.db, { toolVersion: "1", limit: 10 })).toEqual([]);
    bumpInputGeneration(temp.db, call.episodeId);
    expect(pendingCallEchoes(temp.db, { toolVersion: "1", limit: 10 })).toHaveLength(1);
  });

  it("tries a failed one again only with another version of the tool", () => {
    const call = seedCall();
    recordCallEcho(temp.db, decision(call, { decision: "failed" }));
    expect(pendingCallEchoes(temp.db, { toolVersion: "1", limit: 10 })).toEqual([]);
    expect(pendingCallEchoes(temp.db, { toolVersion: "2", limit: 10 })).toHaveLength(1);
  });
});

describe("the derived run", () => {
  it("mirrors its source's chunks, and playback finds it for the episode's generation only", () => {
    const call = seedCall();
    const recorded = recordCallEcho(temp.db, cancelled(call));
    const derived = recorded.derivedTrackRunId ?? 0;
    expect(derivedRunsOf(temp.db, call.episodeId)).toEqual(new Map([[call.trackRunId, derived]]));
    const run = temp.db.statement("SELECT * FROM track_runs WHERE id = ?").get(derived);
    expect(run).toMatchObject({
      track_key: "input:BuiltInMicrophoneDevice#aec",
      source_kind: "input",
      state: "closed",
      derived_from_run_id: call.trackRunId,
      started_wall_ms: t0,
    });
    // Its sample numbers are the source's: a wall time maps to the same sample.
    expect(sampleAtWallMs(temp.db, derived, t0 + 5_000)).toBe(
      sampleAtWallMs(temp.db, call.trackRunId, t0 + 5_000),
    );
    bumpInputGeneration(temp.db, call.episodeId);
    expect(derivedRunsOf(temp.db, call.episodeId).size).toBe(0);
  });

  it("reads its source's tombstones as its own, and is deleted and scrubbed with its source", () => {
    const call = seedCall();
    const derived = recordCallEcho(temp.db, cancelled(call)).derivedTrackRunId ?? 0;
    const result = deleteEpisode(temp.db, call.episodeId, { origin: "app", checkpoint: false });
    if (!result.deleted) throw new Error("expected a deletion");
    const rows = trackAudioRows(temp.db, derived, 0, at(30));
    expect(rows.deleted.length).toBeGreaterThan(0);
    const states = temp.db
      .statement("SELECT id, audio_state FROM chunks WHERE track_run_id = ? ORDER BY sample_start")
      .all(derived);
    const deleted = states
      .filter((row) => row["audio_state"] === "deleted")
      .map((row) => Number(row["id"]));
    expect(deleted.length).toBeGreaterThan(0);
    // Each one is handed to the scrubber with the source's.
    const handed = new Set(result.chunks.map((chunk) => chunk.chunkId));
    expect(deleted.every((id) => handed.has(id))).toBe(true);
    // A chunk already deleted is not handed twice.
    expect(deletedChunks(temp.db, [])).toEqual([]);
  });

  it("expires when its source's audio has gone, and never counts toward the archive's cap", () => {
    const call = seedCall();
    const before = archivedAudioBytes(temp.db);
    const derived = recordCallEcho(temp.db, cancelled(call)).derivedTrackRunId ?? 0;
    expect(archivedAudioBytes(temp.db)).toBe(before);
    expect(orphanedDerivedChunks(temp.db)).toEqual([]);
    temp.db
      .statement(
        "UPDATE chunks SET audio_state = 'expired' WHERE track_run_id = ? AND sample_start = ?",
      )
      .run(call.trackRunId, at(4));
    const orphans = orphanedDerivedChunks(temp.db);
    expect(orphans).toHaveLength(1);
    const orphan = temp.db
      .statement("SELECT track_run_id, sample_start FROM chunks WHERE id = ?")
      .get(orphans[0]?.chunkId ?? 0);
    expect(orphan).toEqual({ track_run_id: derived, sample_start: at(4) });
  });

  it("leaves a backup expired, its decisions with it, so a restored Mac makes it again", () => {
    const call = seedCall();
    const derived = recordCallEcho(temp.db, cancelled(call)).derivedTrackRunId ?? 0;
    const copy = join(temp.dir, "copy.db");
    temp.db.client.exec(`VACUUM INTO '${copy}'`);
    prepareExportCopy(copy, { includeAudio: true });
    const restored = openDatabase(copy, { migrate: false });
    try {
      expect(restored.statement("SELECT count(*) AS n FROM call_echoes").get()?.["n"]).toBe(0);
      const states = restored
        .statement("SELECT DISTINCT audio_state FROM chunks WHERE track_run_id = ?")
        .all(derived)
        .map((row) => row["audio_state"]);
      expect(states).toEqual(["expired"]);
      // The source's archived audio leaves as it is.
      expect(
        restored
          .statement(
            "SELECT count(*) AS n FROM chunks WHERE track_run_id = ? AND audio_state = 'archived'",
          )
          .get(call.trackRunId)?.["n"],
      ).toBe(15);
    } finally {
      restored.close();
    }
  });
});
