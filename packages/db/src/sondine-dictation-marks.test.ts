import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dictationHistory } from "./dictation-history";
import { forgetRange } from "./forget-range";
import { keepPausedDictation, pausedDictationText } from "./sondine-dictation-marks";
import { recordSondineDictation } from "./sondine-dictations";
import { t0, tempDatabase, type TempDatabase } from "./test-helpers";

// A dictation made during a pause is kept like any other (ADR 056, amended
// 2026-12-10): the helper's file for it, a run and a `dictation` episode of
// its own, its transcript the text delivered; and it goes with a range the
// user forgets.

let temp: TempDatabase;
beforeEach(() => {
  temp = tempDatabase();
});
afterEach(() => temp.cleanup());

const UID = "6f1d6c1e-2f6b-4d61-9d0e-5c3a0f2b1a10";
const SAMPLES = 3 * 16_000;

/** Keeps it; null when its time was deleted. */
function tryKeep(cancelled = false) {
  return keepPausedDictation(temp.db, {
    uid: UID,
    sampleRate: 16_000,
    sampleCount: SAMPLES,
    startedWallMs: t0,
    archiveRelPath: `archive/dictations/${UID}/0001.pcm`,
    spoolRelPath: `spool/dictations/${UID}/0001.pcm`,
    chunks: [
      { sampleStart: 0, sampleCount: 32_000, byteOffset: 0, crc32: 1 },
      { sampleStart: 32_000, sampleCount: 16_000, byteOffset: 64_000, crc32: 2 },
    ],
    cancelled,
    nowMs: t0 + 4_000,
  });
}

function keep(cancelled = false) {
  const kept = tryKeep(cancelled);
  if (kept === null) throw new Error("kept");
  return kept;
}

describe("a dictation kept during a pause", () => {
  it("is a closed dictation of Sondine's, its audio archived, its transcript the text delivered", () => {
    const kept = keep();
    const episode = temp.db.client
      .prepare(
        `SELECT e.state, e.context, e.label, e.started_at_ms, e.ended_at_ms, a.bundle_id
         FROM episodes e JOIN apps a ON a.id = e.primary_app_id WHERE e.id = ?`,
      )
      .get(kept.episodeId);
    expect(episode).toEqual({
      state: "closed",
      context: "dictation",
      label: null,
      started_at_ms: t0,
      ended_at_ms: t0 + 3_000,
      bundle_id: "app.sondine",
    });
    // Its audio: every sample, archived, on a run of its own.
    expect(
      temp.db.client
        .prepare(
          `SELECT t.track_key, t.source_kind, sum(c.sample_count) AS samples,
             group_concat(DISTINCT c.audio_state) AS states
           FROM chunks c JOIN track_runs t ON t.id = c.track_run_id WHERE t.id = ?`,
        )
        .get(kept.trackRunId),
    ).toEqual({
      track_key: `phone:${UID}`,
      source_kind: "phone",
      samples: SAMPLES,
      states: "archived",
    });
    // Queued for its transcript, which is the text delivered while it is kept.
    expect(pausedDictationText(temp.db, kept.episodeId)).toBeNull();
    recordSondineDictation(
      temp.db,
      {
        uid: UID,
        startedWallMs: t0,
        endedWallMs: t0 + 3_000,
        engineText: "bonjour camille",
        text: "Bonjour Camille.",
        model: "parakeet-tdt-0.6b-v3-f16",
        appBundleId: null,
        outcome: "none",
      },
      t0 + 4_000,
    );
    expect(pausedDictationText(temp.db, kept.episodeId)).toEqual({
      trackRunId: kept.trackRunId,
      trackKey: `phone:${UID}`,
      sampleEnd: SAMPLES,
      startedWallMs: t0,
      endedWallMs: t0 + 3_000,
      text: "Bonjour Camille.",
    });
    expect(
      temp.db.client
        .prepare("SELECT count(*) AS n FROM jobs WHERE kind = 'analysis' AND state = 'queued'")
        .get(),
    ).toEqual({ n: 1 });
  });

  it("shows in the history as one row, marked when it was cancelled", () => {
    const kept = keep(true);
    expect(dictationHistory(temp.db, { limit: 10 }).items).toEqual([
      expect.objectContaining({ episodeId: kept.episodeId, part: null, cancelled: true }),
    ]);
  });

  it("is never kept over a time the user deleted meanwhile", () => {
    forgetRange(temp.db, {
      fromWallMs: t0 - 1_000,
      toWallMs: t0 + 10_000,
      origin: "app",
      nowMs: t0 + 3_500,
      checkpoint: false,
    });
    expect(tryKeep()).toBeNull();
    expect(temp.db.client.prepare("SELECT count(*) AS n FROM track_runs").get()).toEqual({ n: 0 });
  });

  it("goes with a range the user forgets, mark and audio", () => {
    const kept = keep();
    const forgotten = forgetRange(temp.db, {
      fromWallMs: t0 - 1_000,
      toWallMs: t0 + 10_000,
      origin: "app",
      nowMs: t0 + 20_000,
      checkpoint: false,
    });
    expect(forgotten.episodeIds).toEqual([kept.episodeId]);
    expect(forgotten.chunks).toHaveLength(2);
    expect(
      temp.db.client.prepare("SELECT count(*) AS n FROM sondine_dictation_marks").get(),
    ).toEqual({ n: 0 });
  });
});
