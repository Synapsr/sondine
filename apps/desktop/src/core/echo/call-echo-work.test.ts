import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  bumpInputGeneration,
  deleteEpisode,
  derivedRunsOf,
  openDatabase,
  orphanedDerivedChunks,
  recordOutputRoute,
  type OpenedDatabase,
} from "@sondine/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { call, MIC, RATE, TAP, type Call } from "../../../test/synthetic-call";
import { migrationsDir, tempDataDir, type TempDataDir } from "../../../test/support";
import { createEpisodeMedia } from "../audio/episode-media";
import { crc32 } from "../audio/pcm-io";
import { createTrackAudioReader } from "../audio/read-track-audio";
import type { TrackAudioRange } from "../audio/track-audio";
import {
  CallEchoWork,
  checkBlocks,
  createLeakCheckDetector,
  interleave,
  runTool,
  type CallEchoWorkDeps,
  type ToolRun,
} from "./call-echo-work";

// A call taken on the Mac, made up (test/synthetic-call.ts: synthetic voices,
// turns, the far voice leaking back 15 ms late, or not at all), stored as a
// real database and archive files; the canceller is a stand-in that halves
// the microphone, so what playback reads is told apart from the source.

const T0 = 1_800_000_000_000;
const BLOCK = 2 * RATE;

interface SeededCall {
  readonly episodeId: number;
  readonly micRunId: number;
  readonly tapRunId: number;
  readonly mic: Int16Array;
}

/** A closed call episode: the microphone and the call's tap as archived runs, one region each per turn of speech. */
function seedCall(db: OpenedDatabase, dir: string, scene: Call): SeededCall {
  const samples = scene.timeline.samples;
  const whole = (run: number) =>
    scene.read({ trackRunId: run, sampleStart: 0, sampleEnd: samples }).samples;
  const mic = whole(MIC);
  const run = (
    key: string,
    kind: string,
    audio: Int16Array,
    spans: readonly (readonly [number, number])[],
  ) => {
    const uid = `${kind}-${key.length}-${audio.length}`;
    const archive = `archive/${kind}/${uid}/0001.pcm`;
    const path = join(dir, archive);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, new Uint8Array(audio.buffer, audio.byteOffset, audio.byteLength));
    const id = Number(
      db
        .statement(
          `INSERT INTO track_runs (uid, track_key, source_kind, sample_rate, state, end_reason,
             started_wall_ms, ended_wall_ms, sample_end, updated_at_ms)
           VALUES (?, ?, ?, 16000, 'closed', 'stopped', ?, ?, ?, ?) RETURNING id`,
        )
        .get(uid, key, kind, T0, T0 + (audio.length * 1000) / RATE, audio.length, T0)?.["id"],
    );
    const file = Number(
      db
        .statement(
          `INSERT INTO spool_files (track_run_id, seq, rel_path, sample_start, committed_bytes,
             state, created_wall_ms, closed_wall_ms)
           VALUES (?, 1, ?, 0, ?, 'expired', ?, ?) RETURNING id`,
        )
        .get(id, `spool/${kind}/${uid}/0001.pcm`, audio.length * 2, T0, T0)?.["id"],
    );
    for (let start = 0; start < audio.length; start += BLOCK) {
      const count = Math.min(BLOCK, audio.length - start);
      const bytes = new Uint8Array(audio.buffer, audio.byteOffset + start * 2, count * 2);
      db.statement(
        `INSERT INTO chunks (spool_file_id, track_run_id, byte_offset, byte_length, sample_start,
           sample_count, wall_ms, crc32, audio_state, archive_rel_path, archive_byte_offset)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'archived', ?, ?)`,
      ).run(
        file,
        id,
        start * 2,
        count * 2,
        start,
        count,
        T0 + (start * 1000) / RATE,
        crc32(bytes),
        archive,
        start * 2,
      );
    }
    const regions = spans.map(([from, to]) =>
      Number(
        db
          .statement(
            `INSERT INTO speech_regions (track_run_id, sample_start, sample_end, wall_start_ms,
               wall_end_ms, state, end_reason, vad_version)
             VALUES (?, ?, ?, ?, ?, 'closed', 'track_closed', 'test') RETURNING id`,
          )
          .get(id, from, to, T0 + (from * 1000) / RATE, T0 + (to * 1000) / RATE)?.["id"],
      ),
    );
    return { id, regions, spans };
  };
  const speech = (track: number) =>
    (scene.timeline.tracks[track]?.speech ?? []).map(
      (span) => [span.sampleStart, span.sampleEnd] as const,
    );
  const micRun = run("input:BuiltInMicrophoneDevice", "input", mic, speech(0));
  const tapRun = run("app:com.apple.avconferenced", "app", whole(TAP), speech(1));
  const endMs = T0 + (samples * 1000) / RATE;
  const episodeId = Number(
    db
      .statement(
        `INSERT INTO episodes (state, context, started_at_ms, ended_at_ms, grouping_version,
           classifier_version, created_at_ms, updated_at_ms)
         VALUES ('closed', 'call', ?, ?, 'g1', 'c1', ?, ?) RETURNING id`,
      )
      .get(T0, endMs, T0, T0)?.["id"],
  );
  for (const runRegions of [micRun, tapRun]) {
    runRegions.regions.forEach((regionId, index) => {
      db.statement(
        `INSERT INTO episode_regions (episode_id, speech_region_id, grouping_version, slice_sample_start)
         VALUES (?, ?, 'g1', ?)`,
      ).run(episodeId, regionId, runRegions.spans[index]?.[0] ?? 0);
    });
  }
  return { episodeId, micRunId: micRun.id, tapRunId: tapRun.id, mic };
}

/** The stand-in canceller: `version`, and `cancel` answering each frame with its microphone halved. */
function halvingTool(calls: string[][]): NonNullable<CallEchoWorkDeps["run"]> {
  return (_binary, args, input): ToolRun => {
    calls.push([...args]);
    let frames = 0;
    async function* output(): AsyncGenerator<Uint8Array> {
      if (args[0] === "version") {
        yield new TextEncoder().encode(
          JSON.stringify({ tool: "sondine-aec", version: "test-1", library: "none" }),
        );
        return;
      }
      for await (const piece of input) {
        const samples = new Int16Array(piece.buffer, piece.byteOffset, piece.byteLength / 2);
        const out = new Int16Array(samples.length / 2);
        for (let frame = 0; frame < samples.length / 320; frame++) {
          for (let i = 0; i < 160; i++) {
            out[frame * 160 + i] = Math.round((samples[frame * 320 + 160 + i] ?? 0) / 2);
          }
          frames += 1;
        }
        yield new Uint8Array(out.buffer);
      }
    }
    const ended = Promise.withResolvers<void>();
    return {
      output: (async function* () {
        yield* output();
        ended.resolve();
      })(),
      done: ended.promise.then(() => ({
        code: 0,
        stderr: `${JSON.stringify({ frames, audioMs: frames * 10, cpuMs: 3 })}\n`,
      })),
    };
  };
}

describe("a call's microphone without the far voice", () => {
  let data: TempDataDir;
  let db: OpenedDatabase;
  let reads: TrackAudioRange[];
  let toolCalls: string[][];
  let scrubbed: number[];

  beforeEach(() => {
    data = tempDataDir();
    db = openDatabase(join(data.dir, "sondine.db"), { migrationsFolder: migrationsDir });
    reads = [];
    toolCalls = [];
    scrubbed = [];
  });
  afterEach(() => {
    db.close();
    data.cleanup();
  });

  function work(overrides: Partial<CallEchoWorkDeps> = {}): CallEchoWork {
    const reader = createTrackAudioReader(db, data.dir);
    return new CallEchoWork({
      db,
      dataDir: data.dir,
      reader: () => (range) => {
        reads.push(range);
        return reader(range);
      },
      detector: createLeakCheckDetector(),
      tool: { binary: "/nowhere/sondine-aec" },
      publish: async (publish) => publish(),
      scrub: async (chunks) => {
        scrubbed.push(...chunks.map((chunk) => chunk.chunkId));
      },
      log: { info: () => undefined, warn: () => undefined },
      now: () => T0 + 3_600_000,
      pause: async () => undefined,
      run: halvingTool(toolCalls),
      ...overrides,
    });
  }

  /** The stand-in tool, with `during` run once the tool has taken its first frames. */
  const toolThat = (during: () => void): NonNullable<CallEchoWorkDeps["run"]> => {
    const tool = halvingTool(toolCalls);
    return (binary, args, input, signal) => {
      if (args[0] !== "cancel") return tool(binary, args, input, signal);
      let first = true;
      async function* watched(): AsyncGenerator<Uint8Array> {
        for await (const piece of input) {
          yield piece;
          if (first) during();
          first = false;
        }
      }
      return tool(binary, args, watched(), signal);
    };
  };

  const echoRow = (episodeId: number) =>
    db.statement("SELECT * FROM call_echoes WHERE episode_id = ?").get(episodeId);

  it("finds the far voice in a microphone on the speakers and takes it out, chunk for chunk", async () => {
    const seeded = seedCall(db, data.dir, call({ seconds: 90, turnSeconds: 6 }));
    const outcome = await work().next();
    expect(outcome).toMatchObject({ kind: "done", decision: "cancelled" });
    const row = echoRow(seeded.episodeId);
    // The correlator heard the leak about 15 ms after the tap.
    expect(row?.["check_lag_ms"]).toBeGreaterThanOrEqual(0);
    expect(row?.["check_lag_ms"]).toBeLessThanOrEqual(60);
    expect(row?.["cancelled_audio_ms"]).toBe(90_000);
    const derived = derivedRunsOf(db, seeded.episodeId).get(seeded.micRunId);
    expect(derived).toBeDefined();
    // Its chunks are the source's, and its audio what the tool wrote.
    const chunks = (run: number) =>
      db
        .statement(
          "SELECT sample_start, sample_count FROM chunks WHERE track_run_id = ? ORDER BY sample_start",
        )
        .all(run);
    expect(chunks(derived ?? 0)).toEqual(chunks(seeded.micRunId));
    const copy = createTrackAudioReader(
      db,
      data.dir,
    )({
      trackRunId: derived ?? 0,
      sampleStart: 0,
      sampleEnd: seeded.mic.length,
    }).samples;
    expect(copy[RATE]).toBe(Math.round((seeded.mic[RATE] ?? 0) / 2));
    expect(copy.at(-1)).toBe(Math.round((seeded.mic.at(-1) ?? 0) / 2));
    expect(toolCalls).toEqual([["version"], ["cancel"]]);
    // Nothing waits any more.
    expect(await work().next()).toBeNull();

    // Playback reads the copy, never the microphone it replaces.
    const media = createEpisodeMedia({
      db,
      reader: () => (range) => {
        reads.push(range);
        return createTrackAudioReader(db, data.dir)(range);
      },
      defer: (next) => next(),
      levels: () => ({ tracks: [], gains: new Map() }),
    });
    expect(media.playback(seeded.episodeId)).not.toBeNull();
    reads.length = 0;
    const reply = await media.read({
      type: "media-read",
      requestId: 1,
      episodeId: seeded.episodeId,
      generation: 1,
      range: { kind: "range", start: 0, end: null },
    });
    expect(reply.ok).toBe(true);
    expect(reads.some((range) => range.trackRunId === derived)).toBe(true);
    expect(reads.some((range) => range.trackRunId === seeded.micRunId)).toBe(false);
  });

  it("leaves a call heard through headphones as it was, without the check or the tool", async () => {
    const seeded = seedCall(db, data.dir, call({ seconds: 40, turnSeconds: 6 }));
    recordOutputRoute(db, { route: "headphones", nowMs: T0 - 1000 });
    reads.length = 0;
    expect(await work().next()).toMatchObject({ decision: "headphones" });
    expect(reads).toEqual([]);
    expect(toolCalls).toEqual([["version"]]);
    expect(derivedRunsOf(db, seeded.episodeId).size).toBe(0);
  });

  it("checks a call on the speakers that switched to headphones midway", async () => {
    seedCall(db, data.dir, call({ seconds: 40, turnSeconds: 6, leakDb: null }));
    recordOutputRoute(db, { route: "speakers", nowMs: T0 - 1000 });
    recordOutputRoute(db, { route: "headphones", nowMs: T0 + 10_000 });
    const outcome = await work().next();
    expect(outcome?.kind === "done" ? outcome.decision : null).not.toBe("headphones");
  });

  it("is sure of no leak when the microphone never hears the far voice, and runs no canceller", async () => {
    const seeded = seedCall(db, data.dir, call({ seconds: 150, turnSeconds: 6, leakDb: null }));
    expect(await work().next()).toMatchObject({ decision: "no_leak" });
    expect(toolCalls).toEqual([["version"]]);
    const row = echoRow(seeded.episodeId);
    expect(row?.["check_lag_ms"]).toBeNull();
    // Most of the far voice judged (8 stretches of 30 s): sure.
    expect(row?.["check_speech_ms"]).toBeGreaterThan(40_000);
  });

  it("runs the canceller when the check is unsure: too little of the far voice to judge", async () => {
    seedCall(db, data.dir, call({ seconds: 14, turnSeconds: 6, leakDb: null }));
    expect(await work().next()).toMatchObject({ decision: "cancelled" });
  });

  it("deletes the copy's audio with the microphone's, and expires it with it", async () => {
    const seeded = seedCall(db, data.dir, call({ seconds: 30, turnSeconds: 6 }));
    await work().next();
    const derived = derivedRunsOf(db, seeded.episodeId).get(seeded.micRunId) ?? 0;
    // The source's first chunk expires: its copy goes at the next expiry pass.
    db.statement(
      "UPDATE chunks SET audio_state = 'expired' WHERE track_run_id = ? AND sample_start = 0",
    ).run(seeded.micRunId);
    const orphans = orphanedDerivedChunks(db);
    expect(orphans).toHaveLength(1);
    expect(orphans[0]?.archiveRelPath).toMatch(/^archive\/aec\//);
    // Deleting the episode deletes the copy's chunks too, handed to the scrubber.
    const result = deleteEpisode(db, seeded.episodeId, { origin: "app", checkpoint: false });
    if (!result.deleted) throw new Error("expected a deletion");
    const copyChunks = db
      .statement("SELECT id, audio_state FROM chunks WHERE track_run_id = ? AND sample_start > 0")
      .all(derived);
    expect(copyChunks.every((chunk) => chunk["audio_state"] === "deleted")).toBe(true);
    const handed = new Set(result.chunks.map((chunk) => chunk.chunkId));
    expect(copyChunks.every((chunk) => handed.has(Number(chunk["id"])))).toBe(true);
    expect(echoRow(seeded.episodeId)).toBeUndefined();
  });

  it("makes the copy again for a new generation, and deletes the one it replaces", async () => {
    const seeded = seedCall(db, data.dir, call({ seconds: 30, turnSeconds: 6 }));
    await work().next();
    const first = derivedRunsOf(db, seeded.episodeId).get(seeded.micRunId) ?? 0;
    bumpInputGeneration(db, seeded.episodeId);
    // The old copy was for another generation: playback no longer reads it.
    expect(derivedRunsOf(db, seeded.episodeId).size).toBe(0);
    expect(await work().next()).toMatchObject({ decision: "cancelled" });
    const second = derivedRunsOf(db, seeded.episodeId).get(seeded.micRunId) ?? 0;
    expect(second).not.toBe(first);
    const left = db
      .statement(
        "SELECT count(*) AS n FROM chunks WHERE track_run_id = ? AND audio_state <> 'deleted'",
      )
      .get(first);
    expect(left?.["n"]).toBe(0);
    expect(scrubbed.length).toBeGreaterThan(0);
  });

  it("never publishes a copy of audio deleted or taken while the tool ran", async () => {
    const seeded = seedCall(db, data.dir, call({ seconds: 30, turnSeconds: 6 }));
    // « Text only » takes the audio of the first two chunks mid-run: no tombstone, only the chunks' state.
    const outcome = await work({
      run: toolThat(() => {
        db.statement(
          "UPDATE chunks SET audio_state = 'deleted' WHERE track_run_id = ? AND sample_start < ?",
        ).run(seeded.micRunId, 2 * BLOCK);
      }),
    }).next();
    expect(outcome).toMatchObject({ decision: "cancelled" });
    const derived = derivedRunsOf(db, seeded.episodeId).get(seeded.micRunId) ?? 0;
    const starts = db
      .statement("SELECT sample_start FROM chunks WHERE track_run_id = ? ORDER BY sample_start")
      .all(derived)
      .map((row) => Number(row["sample_start"]));
    expect(starts[0]).toBe(2 * BLOCK);
    // Its bytes are gone from the file too, not only from the rows.
    const path = db
      .statement("SELECT archive_rel_path FROM chunks WHERE track_run_id = ? LIMIT 1")
      .get(derived)?.["archive_rel_path"];
    const bytes = readFileSync(join(data.dir, String(path)));
    expect(bytes.subarray(0, 2 * BLOCK * 2).every((byte) => byte === 0)).toBe(true);
    expect(bytes.subarray(2 * BLOCK * 2).some((byte) => byte !== 0)).toBe(true);
  });

  it("publishes nothing when the episode changed while the tool ran, and looks again", async () => {
    const seeded = seedCall(db, data.dir, call({ seconds: 30, turnSeconds: 6 }));
    const outcome = await work({
      run: toolThat(() => bumpInputGeneration(db, seeded.episodeId)),
    }).next();
    expect(outcome?.kind).toBe("stale");
    expect(echoRow(seeded.episodeId)).toBeUndefined();
    expect(
      db
        .statement("SELECT count(*) AS n FROM track_runs WHERE derived_from_run_id IS NOT NULL")
        .get()?.["n"],
    ).toBe(0);
    expect(await work().next()).toMatchObject({ decision: "cancelled" });
  });

  it("deletes the copy a later decision replaces, whatever that decision", async () => {
    const seeded = seedCall(db, data.dir, call({ seconds: 30, turnSeconds: 6 }));
    await work().next();
    const first = derivedRunsOf(db, seeded.episodeId).get(seeded.micRunId) ?? 0;
    bumpInputGeneration(db, seeded.episodeId);
    recordOutputRoute(db, { route: "headphones", nowMs: T0 - 1000 });
    expect(await work().next()).toMatchObject({ decision: "headphones" });
    const left = db
      .statement(
        "SELECT count(*) AS n FROM chunks WHERE track_run_id = ? AND audio_state <> 'deleted'",
      )
      .get(first);
    expect(left?.["n"]).toBe(0);
    expect(scrubbed.length).toBe(15);
  });

  it("creates its output only once retention's startup recovery has run", async () => {
    seedCall(db, data.dir, call({ seconds: 14, turnSeconds: 6 }));
    const seen: boolean[] = [];
    await work({
      publish: async (publish) => {
        seen.push(existsSync(join(data.dir, "archive", "aec")));
        return publish();
      },
    }).next();
    // The first time it waits on retention, no file of its own exists yet.
    expect(seen[0]).toBe(false);
  });

  it("records a failed canceller, and does not try again before another version", async () => {
    const seeded = seedCall(db, data.dir, call({ seconds: 14, turnSeconds: 6 }));
    const failing = new CallEchoWork({
      db,
      dataDir: data.dir,
      reader: () => createTrackAudioReader(db, data.dir),
      detector: createLeakCheckDetector(),
      tool: { binary: "/nowhere/sondine-aec" },
      publish: async (publish) => publish(),
      scrub: async () => undefined,
      log: { info: () => undefined, warn: () => undefined },
      pause: async () => undefined,
      run: (binary, args, input, signal) =>
        args[0] === "version"
          ? halvingTool([])(binary, args, input, signal)
          : {
              output: (async function* () {})(),
              done: Promise.resolve({ code: 1, stderr: "boom" }),
            },
    });
    expect(await failing.next()).toMatchObject({ decision: "failed" });
    expect(await failing.next()).toBeNull();
    expect(derivedRunsOf(db, seeded.episodeId).size).toBe(0);
    // Nothing was left in the archive.
    expect(() => readFileSync(join(data.dir, "archive", "aec"))).toThrow();
  });
});

describe("the check's stretches and the tool's frames", () => {
  it("picks the 30 s stretches where the far voice speaks most, in order", () => {
    const far = [
      { startMs: 0, endMs: 5_000 },
      { startMs: 30_000, endMs: 59_000 },
      { startMs: 95_000, endMs: 100_000 },
    ];
    expect(checkBlocks(far, 0, 120 * RATE)).toEqual([
      { from: 0, to: 30 * RATE, speechMs: 5_000 },
      { from: 30 * RATE, to: 60 * RATE, speechMs: 29_000 },
      { from: 90 * RATE, to: 120 * RATE, speechMs: 5_000 },
    ]);
  });

  it("interleaves 10 ms of the far end then 10 ms of the microphone, padding the last frame", () => {
    const far = Int16Array.from({ length: 200 }, (_, i) => i);
    const near = Int16Array.from({ length: 200 }, (_, i) => -i);
    const out = new Int16Array(interleave(far, near).buffer);
    expect(out.length).toBe(640);
    expect(out[159]).toBe(159);
    expect(out[160]).toBe(0);
    expect(out[320]).toBe(160);
    expect(out[480]).toBe(-160);
    expect(out[480 + 40]).toBe(0);
  });
});

describe("running the tool", () => {
  it("rejects a tool that cannot start without an unhandled rejection, stdout first", async () => {
    const run = runTool(
      "/nowhere/sondine-aec",
      ["version"],
      (async function* () {})(),
      new AbortController().signal,
    );
    for await (const piece of run.output) void piece;
    // The spawn error came while stdout was read: it is held for `done`.
    await new Promise((resolve) => setTimeout(resolve, 20));
    await expect(run.done).rejects.toThrow(/ENOENT/);
  });

  it("rejects an aborted tool the same way", async () => {
    const abort = new AbortController();
    const run = runTool(
      "/bin/cat",
      [],
      (async function* () {
        yield new Uint8Array(4);
      })(),
      abort.signal,
    );
    abort.abort();
    for await (const piece of run.output) void piece;
    await new Promise((resolve) => setTimeout(resolve, 20));
    await expect(run.done).rejects.toThrow();
  });
});
