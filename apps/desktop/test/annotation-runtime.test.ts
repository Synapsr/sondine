import { existsSync, mkdirSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  annotationOf,
  expireAnnotationFilm,
  annotationKey,
  closeSpeechRegion,
  dropPinnedContext,
  listContextItems,
  setDictationSettings,
  getContextItem,
  openSpeechRegion,
  upsertTrackRun,
  type Database as Db,
} from "@sondine/db";
import type { DictationSettings } from "@sondine/api";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Annotations, sweepCallFolders } from "../src/core/annotation/annotation-layer";
import { Api, contextItemOf } from "../src/core/api-services";
import { ContextStore } from "../src/core/context/context-layer";
import { Database } from "../src/core/database";
import { makeCoreRuntime, type CoreRuntime } from "../src/core/runtime";
import { CoreState } from "../src/core/status/core-state";
import { DATA_LAYOUT } from "../src/shared/data-layout";
import { parseContextMediaUrl } from "../src/shared/media-url";
import { captureOptions, recordingMain, tempDataDir, waitUntil } from "./support";

// An annotation of a call through the real core (ADR 065): the folder
// sondine-annotate leaves is adopted as a context item, its pieces of film,
// keyframes and sheet kept as context files, pinned on the microphone over
// the stretch it was filmed; the setting reaches main; the film goes after
// its 7 days, the keyframes stay.

const T0 = Date.UTC(2026, 11, 16, 9, 0, 0);
/** The run's continuous clock at sample 0. */
const CLOCK_US = 7_000_000_000;
const us = (seconds: number) => CLOCK_US + seconds * 1_000_000;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

/** A stand-in sondine-annotate: `probe` and `request` answer `screen`, as the helper prints them. */
function fakeHelper(dir: string, screen: "granted" | "refused") {
  const path = join(dir, "fake-sondine-annotate");
  writeFileSync(path, `#!/bin/sh\necho '{"screen":"${screen}"}'\n`, { mode: 0o755 });
  return path;
}

function setup(screen: "granted" | "refused" | null = null) {
  const data = tempDataDir();
  cleanups.push(() => data.cleanup());
  const main = recordingMain();
  const annotateBinary = screen === null ? null : fakeHelper(data.dir, screen);
  const runtime = makeCoreRuntime(data.config({ annotateBinary }), main, captureOptions(data));
  cleanups.push(() => runtime.dispose());
  return { data, main, runtime };
}

/** A call's episode over 10–40 s of microphone, with chunks timed on the continuous clock. */
function seedCall(runtime: CoreRuntime) {
  return runtime.runPromise(
    Effect.map(Database, (db: Db) => {
      const { trackRunId } = upsertTrackRun(db, {
        uid: "run-annotation",
        trackKey: "input:BuiltInMicrophoneDevice",
        sourceKind: "input",
        device: {
          uid: "BuiltInMicrophoneDevice",
          name: "Micro",
          transport: "built_in",
          hasInput: true,
          seenAtMs: T0,
        },
        startedWallMs: T0,
        nowMs: T0,
      });
      const { speechRegionId } = openSpeechRegion(db, {
        trackRunId,
        sampleStart: 160_000,
        wallStartMs: T0 + 10_000,
        vadVersion: "silero-6.2",
      });
      closeSpeechRegion(db, {
        trackRunId,
        sampleStart: 160_000,
        sampleEnd: 640_000,
        wallEndMs: T0 + 40_000,
        endReason: "silence",
      });
      const episodeId = Number(
        db
          .statement(
            `INSERT INTO episodes (state, context, size, started_at_ms, ended_at_ms, grouping_version,
               classifier_version, created_at_ms, updated_at_ms)
             VALUES ('closed', 'call', 'conversation', ?, ?, 'g1', 'c1', ?, ?)`,
          )
          .run(T0 + 10_000, T0 + 40_000, T0, T0).lastInsertRowid,
      );
      db.statement(
        `INSERT INTO episode_regions (episode_id, speech_region_id, grouping_version, slice_sample_start)
         VALUES (?, ?, 'g1', 160000)`,
      ).run(episodeId, speechRegionId);
      const file = Number(
        db
          .statement(
            `INSERT INTO spool_files (track_run_id, seq, rel_path, sample_start, committed_bytes, state, created_wall_ms)
             VALUES (?, 1, 'spool/annotation.pcm', 0, 0, 'open', ?) RETURNING id`,
          )
          .get(trackRunId, T0)?.["id"],
      );
      for (let second = 0; second < 40; second += 2) {
        db.statement(
          `INSERT INTO chunks (spool_file_id, track_run_id, byte_offset, byte_length, sample_start,
             sample_count, continuous_us, wall_ms, crc32) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
        ).run(
          file,
          trackRunId,
          second * 32_000,
          64_000,
          second * 16_000,
          32_000,
          us(second),
          T0 + second * 1000,
        );
      }
      return { episodeId, trackRunId };
    }),
  );
}

/** What sondine-annotate leaves for one annotation, with stand-in bytes. */
function writeHelperOutput(
  root: string,
  name: string,
  pieces = ["piece-001.mp4"],
  span = { startUs: us(12), endUs: us(14) },
) {
  const call = join(root, name.split("/")[0] ?? "");
  const folder = join(root, name);
  mkdirSync(join(folder, "frames"), { recursive: true });
  for (const piece of pieces)
    writeFileSync(
      join(call, piece),
      piece === "piece-001.mp4" ? "film bytes" : `film bytes of ${piece}`,
    );
  // The record as the helper writes it, its keys sorted: its revision, its span in ns on the
  // continuous clock, and its pieces before it, each with a `startNs` of its own.
  writeFileSync(
    `${folder}.json`,
    `{"endNs":${span.endUs}000,"name":"${basename(name)}.json","pieces":[${pieces
      .map(
        (piece, index) =>
          `{"file":"${piece}","startNs":${span.startUs + 250_000 + index * 60_000_000}123}`,
      )
      .join(",")}],"startNs":${span.startUs}000,"version":1}`,
  );
  writeFileSync(join(folder, "frames", "frame-01.jpg"), "frame bytes");
  writeFileSync(join(folder, "contact-sheet.jpg"), "sheet bytes");
  writeFileSync(
    join(folder, "annotation.json"),
    JSON.stringify({
      formatVersion: 1,
      annotation: {
        keyframes: [{ index: 1, file: "frames/frame-01.jpg" }],
        contactSheet: "contact-sheet.jpg",
        videoSegments: pieces.map((piece, index) => ({
          file: `../${piece}`,
          kind: "filmed",
          startMs: index * 60_000,
          durationMs: 6000,
        })),
        marks: [{ description: "circled region x 0.30–0.41, y 0.25–0.32" }],
      },
    }),
  );
  return { call, folder };
}

const contextFiles = (dir: string) =>
  readdirSync(join(dir, DATA_LAYOUT.contextDir)).filter((file) => /^[0-9a-f]{64}$/u.test(file));

describe("the draw key beside the dictation (ADR 065)", () => {
  it("holds nothing while annotating is off, gives way when turned on, then is checked", async () => {
    const { runtime } = setup("granted");
    const services = await runtime.runPromise(Api);
    const base = (await services.dictation.status()).settings;
    const dictation = (key: "right-control" | "right-option"): DictationSettings => ({
      ...base,
      enabled: true,
      shortcuts: [{ kind: "key", key }],
    });
    // Off: ⌃ by default holds nothing, so the dictation may take right ⌃.
    await expect(services.dictation.setSettings(dictation("right-control"))).resolves.toBeDefined();
    // On: ⌃ meets right ⌃, so the draw key becomes the first free one, left ⌃.
    expect((await services.annotation.setEnabled({ enabled: true })).drawKey).toBe("left-control");
    await services.annotation.setDrawKey({ drawKey: "right-option" });
    await expect(services.dictation.setSettings(dictation("right-option"))).rejects.toThrow();
    await expect(services.annotation.setDrawKey({ drawKey: "control" })).rejects.toThrow();
  });
});

describe("one annotation per call (ADR 065)", () => {
  it("grows the call's card by a moment at each revision, takes the film at the last", async () => {
    const { data, runtime } = setup("granted");
    const services = await runtime.runPromise(Api);
    const { episodeId } = await seedCall(runtime);
    const root = join(data.dir, DATA_LAYOUT.annotationsDir);
    const callName = "call-1-2026-12-16T09-00-12";
    const { call } = writeHelperOutput(root, `${callName}/annotation-001-r01`, [
      "annotation-001-m01.mp4",
    ]);
    const first = { episodeId, startUs: us(12), endUs: us(14) };
    await services.annotation.finished({
      ...first,
      annotation: `${callName}/annotation-001-r01`,
      final: false,
    });
    // The helper still films into the call's folder: its first piece stays there.
    expect(existsSync(join(call, "annotation-001-m01.mp4"))).toBe(true);
    writeHelperOutput(root, `${callName}/annotation-001-r02`, [
      "annotation-001-m01.mp4",
      "annotation-001-m02.mp4",
    ]);
    await services.annotation.finished({
      ...first,
      endUs: us(30),
      annotation: `${callName}/annotation-001-r02`,
      final: true,
    });
    const rows = await runtime.runPromise(
      Effect.map(Database, (db: Db) =>
        db
          .statement(
            `SELECT i.id, a.end_us, (SELECT count(*) FROM context_annotation_files f
               WHERE f.item_id = i.id AND f.role = 'film') AS films
             FROM context_items i JOIN context_annotations a ON a.item_id = i.id`,
          )
          .all(),
      ),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.["films"]).toBe(2);
    expect(rows[0]?.["end_us"]).toBe(us(30));
    // The last revision took the film and cleared the call's folder.
    expect(existsSync(call)).toBe(false);
    // A revision finished late (out of order) changes nothing.
    writeHelperOutput(root, `${callName}/annotation-001-r01`, ["annotation-001-m01.mp4"]);
    await services.annotation.finished({
      ...first,
      annotation: `${callName}/annotation-001-r01`,
      final: false,
    });
    const after = await runtime.runPromise(
      Effect.map(Database, (db: Db) =>
        db.statement("SELECT end_us FROM context_annotations").all(),
      ),
    );
    expect(after).toEqual([{ end_us: us(30) }]);
  });

  const filmRows = (runtime: CoreRuntime) =>
    runtime.runPromise(
      Effect.map(Database, (db: Db) =>
        db
          .statement(
            `SELECT i.id, a.end_us, (SELECT count(*) FROM context_annotation_files f
               WHERE f.item_id = i.id AND f.role = 'film') AS films
             FROM context_items i JOIN context_annotations a ON a.item_id = i.id`,
          )
          .all(),
      ),
    );

  it("takes two revisions arriving at once one after the other: one card, the later one wins", async () => {
    const { data, runtime } = setup("granted");
    const services = await runtime.runPromise(Api);
    const { episodeId } = await seedCall(runtime);
    const root = join(data.dir, DATA_LAYOUT.annotationsDir);
    const callName = "call-1-2026-12-16T09-00-12";
    writeHelperOutput(root, `${callName}/annotation-001-r01`, ["annotation-001-m01.mp4"]);
    writeHelperOutput(root, `${callName}/annotation-001-r02`, [
      "annotation-001-m01.mp4",
      "annotation-001-m02.mp4",
    ]);
    const first = { episodeId, startUs: us(12), endUs: us(14) };
    // r01 on a quiet, r02 the final one right after: neither waits for the other.
    await Promise.all([
      services.annotation.finished({
        ...first,
        annotation: `${callName}/annotation-001-r01`,
        final: false,
      }),
      services.annotation.finished({
        ...first,
        endUs: us(30),
        annotation: `${callName}/annotation-001-r02`,
        final: true,
      }),
    ]);
    const rows = await filmRows(runtime);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.["films"]).toBe(2);
    expect(rows[0]?.["end_us"]).toBe(us(30));
  });

  it("grows the same card after core restarted during the call", async () => {
    const { data, runtime } = setup("granted");
    const services = await runtime.runPromise(Api);
    const { episodeId } = await seedCall(runtime);
    const root = join(data.dir, DATA_LAYOUT.annotationsDir);
    const callName = "call-1-2026-12-16T09-00-12";
    writeHelperOutput(root, `${callName}/annotation-001-r01`, ["annotation-001-m01.mp4"]);
    const first = { episodeId, startUs: us(12), endUs: us(14) };
    await services.annotation.finished({
      ...first,
      annotation: `${callName}/annotation-001-r01`,
      final: false,
    });
    await runtime.dispose();
    // A new core on the same data: it knows nothing of the call but its card.
    const again = makeCoreRuntime(
      data.config({ annotateBinary: fakeHelper(data.dir, "granted") }),
      recordingMain(),
      captureOptions(data),
    );
    cleanups.push(() => again.dispose());
    const restarted = await again.runPromise(Api);
    writeHelperOutput(root, `${callName}/annotation-001-r02`, [
      "annotation-001-m01.mp4",
      "annotation-001-m02.mp4",
    ]);
    await restarted.annotation.finished({
      ...first,
      endUs: us(30),
      annotation: `${callName}/annotation-001-r02`,
      final: true,
    });
    const rows = await filmRows(again);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.["films"]).toBe(2);
  });

  it("never brings back a film a private zone took during the call", async () => {
    const { data, runtime } = setup("granted");
    const services = await runtime.runPromise(Api);
    const { episodeId } = await seedCall(runtime);
    const root = join(data.dir, DATA_LAYOUT.annotationsDir);
    const callName = "call-1-2026-12-16T09-00-12";
    writeHelperOutput(root, `${callName}/annotation-001-r01`, ["annotation-001-m01.mp4"]);
    const first = { episodeId, startUs: us(12), endUs: us(14) };
    await services.annotation.finished({
      ...first,
      annotation: `${callName}/annotation-001-r01`,
      final: false,
    });
    const itemId = Number((await filmRows(runtime))[0]?.["id"]);
    await runtime.runPromise(
      Effect.map(Database, (db: Db) => expireAnnotationFilm(db, itemId, Date.now())),
    );
    const { call } = writeHelperOutput(root, `${callName}/annotation-001-r02`, [
      "annotation-001-m01.mp4",
      "annotation-001-m02.mp4",
    ]);
    await services.annotation.finished({
      ...first,
      endUs: us(30),
      annotation: `${callName}/annotation-001-r02`,
      final: true,
    });
    const rows = await filmRows(runtime);
    expect(rows[0]?.["films"]).toBe(0);
    expect(rows[0]?.["end_us"]).toBe(us(30));
    expect(existsSync(call)).toBe(false);
  });

  it("sweeps a call's folder 6 minutes after the call ends, not at the next launch", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    cleanups.push(() => {
      vi.useRealTimers();
    });
    const { data, runtime } = setup("granted");
    await runtime.runPromise(Api);
    const root = join(data.dir, DATA_LAYOUT.annotationsDir);
    // The launch's sweeps are done.
    await vi.advanceTimersByTimeAsync(8 * 60_000);
    const recordCall = (episodeId: number | null) =>
      runtime.runPromise(
        Effect.flatMap(CoreState, (state) =>
          state.update((status) => ({
            ...status,
            listening: {
              ...status.listening,
              call:
                episodeId === null
                  ? null
                  : {
                      callId: "call",
                      bundleId: "com.example.call",
                      name: "Call",
                      sinceMs: T0,
                      episodeId,
                    },
            },
          })),
        ),
      );
    await recordCall(5);
    // The helper made the call's folder when the call began; nothing was captured in it.
    const folder = join(root, "call-5-2026-12-17T08-59-23");
    mkdirSync(folder);
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(folder, old, old);
    await recordCall(null);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(existsSync(folder)).toBe(true);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    await waitUntil(() => !existsSync(folder), { label: "the ended call's folder swept" });
  });

  it("adopts at start what a quit left: the call's latest revision, then its folder goes", async () => {
    const { data, runtime } = setup("granted");
    const services = await runtime.runPromise(Api);
    const { episodeId } = await seedCall(runtime);
    const root = join(data.dir, DATA_LAYOUT.annotationsDir);
    const left = "call-1-2026-12-16T09-00-12";
    writeHelperOutput(root, `${left}/annotation-001-r01`, ["annotation-001-m01.mp4"]);
    writeHelperOutput(
      root,
      `${left}/annotation-001-r02`,
      ["annotation-001-m01.mp4", "annotation-001-m02.mp4"],
      { startUs: us(12), endUs: us(30) },
    );
    // A capture thrown away left its piece; a crash left a copy; the quit left r03 half written
    // (its record, no manifest): r02 is the call's last revision.
    writeFileSync(join(root, left, "annotation-001-m03.mp4"), "dropped");
    writeFileSync(join(root, left, "annotation-001-r03.json"), "{}");
    mkdirSync(join(root, left, "annotation-001-r03"));
    mkdirSync(join(root, "rework-9-x"));
    // The call being recorded, and a call that ended a minute ago, stay.
    writeHelperOutput(root, "call-7-2026-12-16T10-00-00/annotation-001-r01", [
      "annotation-001-m01.mp4",
    ]);
    writeHelperOutput(root, "call-8-2026-12-16T10-00-00/annotation-001-r01", [
      "annotation-001-m01.mp4",
    ]);
    const nowMs = Date.now();
    const old = new Date(nowMs - 10 * 60_000);
    const age = (path: string) => {
      for (const name of readdirSync(path, { recursive: true }))
        utimesSync(join(path, String(name)), old, old);
      utimesSync(path, old, old);
    };
    for (const name of [left, "rework-9-x", "call-7-2026-12-16T10-00-00"]) age(join(root, name));
    expect(
      await sweepCallFolders(root, 7, nowMs, (input) =>
        services.annotation.finished({ ...input, episodeId }),
      ),
    ).toEqual({ adopted: 1, removed: 2 });
    expect(readdirSync(root).toSorted()).toEqual([
      "call-7-2026-12-16T10-00-00",
      "call-8-2026-12-16T10-00-00",
    ]);
    const rows = await filmRows(runtime);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.["films"]).toBe(2);
    expect(rows[0]?.["end_us"]).toBe(us(30));
    // The annotation's own start, not its first piece's: the card grows from the same call later.
    const started = await runtime.runPromise(
      Effect.map(Database, (db: Db) =>
        db.statement("SELECT start_us FROM context_annotations").get(),
      ),
    );
    expect(started?.["start_us"]).toBe(us(12));
    // With no call recorded, a crash's copy goes too (it may hold words).
    mkdirSync(join(root, "zoom-3-y"));
    age(join(root, "zoom-3-y"));
    // (and call 7, no longer recorded)
    expect((await sweepCallFolders(root, null, nowMs, services.annotation.finished)).removed).toBe(
      2,
    );
    expect(existsSync(join(root, "zoom-3-y"))).toBe(false);
  });

  it("hides a card removed during the call, keeps it growing, and ⌘Z shows it as it is then", async () => {
    const { data, runtime } = setup("granted");
    const services = await runtime.runPromise(Api);
    const { episodeId } = await seedCall(runtime);
    const root = join(data.dir, DATA_LAYOUT.annotationsDir);
    const callName = "call-1-2026-12-16T09-00-12";
    const first = { episodeId, startUs: us(12), endUs: us(14) };
    const shown = () =>
      runtime.runPromise(
        Effect.map(Database, (db: Db) =>
          listContextItems(db, episodeId).filter((item) => item.kind === "annotation"),
        ),
      );
    writeHelperOutput(root, `${callName}/annotation-001-r01`, ["annotation-001-m01.mp4"]);
    await services.annotation.finished({
      ...first,
      annotation: `${callName}/annotation-001-r01`,
      final: false,
    });
    const itemId = Number((await filmRows(runtime))[0]?.["id"]);
    // ✕ during the call, then a new stroke: the card is hidden, its rows grow all the same.
    await services.context.remove({ itemId });
    expect(await shown()).toHaveLength(0);
    writeHelperOutput(root, `${callName}/annotation-001-r02`, [
      "annotation-001-m01.mp4",
      "annotation-001-m02.mp4",
    ]);
    await services.annotation.finished({
      ...first,
      endUs: us(20),
      annotation: `${callName}/annotation-001-r02`,
      final: false,
    });
    expect(await shown()).toHaveLength(0);
    expect((await filmRows(runtime))[0]?.["end_us"]).toBe(us(20));
    // ⌘Z: the one card shows again, with the moment drawn while it was hidden; it grows on.
    await services.history.undo();
    expect((await shown()).map((item) => item.id)).toEqual([itemId]);
    writeHelperOutput(root, `${callName}/annotation-001-r03`, [
      "annotation-001-m01.mp4",
      "annotation-001-m02.mp4",
      "annotation-001-m03.mp4",
    ]);
    await services.annotation.finished({
      ...first,
      endUs: us(30),
      annotation: `${callName}/annotation-001-r03`,
      final: true,
    });
    const rows = await filmRows(runtime);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.["end_us"]).toBe(us(30));
    expect(rows[0]?.["films"]).toBe(3);
  });

  it("forgets a removed card whose conversation is then forgotten, its film off the disk at once", async () => {
    const { data, runtime } = setup("granted");
    const services = await runtime.runPromise(Api);
    const { episodeId } = await seedCall(runtime);
    const root = join(data.dir, DATA_LAYOUT.annotationsDir);
    const callName = "call-1-2026-12-16T09-00-12";
    const first = { episodeId, startUs: us(12), endUs: us(14) };
    writeHelperOutput(root, `${callName}/annotation-001-r01`, ["annotation-001-m01.mp4"]);
    await services.annotation.finished({
      ...first,
      annotation: `${callName}/annotation-001-r01`,
      final: false,
    });
    const itemId = Number((await filmRows(runtime))[0]?.["id"]);
    await services.context.remove({ itemId });
    // The helper still holds the call's film, a moment more under way.
    writeFileSync(join(root, callName, "annotation-001-m02.mp4"), "film of the next moment");
    // The conversation's stretch is forgotten: the hidden card goes, the film with it, now.
    await runtime.runPromise(
      Effect.map(Database, (db: Db) => {
        const run = db.statement("SELECT track_run_id FROM context_items").get();
        return dropPinnedContext(db, Number(run?.["track_run_id"]), 0, 40 * 16_000);
      }),
    );
    expect(await filmRows(runtime)).toHaveLength(0);
    await waitUntil(() => !existsSync(join(root, callName, "annotation-001-m02.mp4")));
    expect(existsSync(join(root, callName, "annotation-001-m01.mp4"))).toBe(false);
  });

  it("finds a forgotten call's film after core restarted during the call, and tells the helper", async () => {
    const { data, runtime } = setup("granted");
    const services = await runtime.runPromise(Api);
    const { episodeId } = await seedCall(runtime);
    const root = join(data.dir, DATA_LAYOUT.annotationsDir);
    const callName = "call-1-2026-12-16T09-00-12";
    writeHelperOutput(root, `${callName}/annotation-001-r01`, ["annotation-001-m01.mp4"]);
    await services.annotation.finished({
      episodeId,
      startUs: us(12),
      endUs: us(14),
      annotation: `${callName}/annotation-001-r01`,
      final: false,
    });
    await runtime.dispose();
    // A new core knows nothing of the call: its record went at adoption, its mark stays.
    const main = recordingMain();
    const again = makeCoreRuntime(
      data.config({ annotateBinary: fakeHelper(data.dir, "granted") }),
      main,
      captureOptions(data),
    );
    cleanups.push(() => again.dispose());
    await again.runPromise(Api);
    writeFileSync(join(root, callName, "annotation-001-m02.mp4"), "the next moment");
    await again.runPromise(
      Effect.map(Database, (db: Db) => {
        const run = db.statement("SELECT track_run_id FROM context_items").get();
        return dropPinnedContext(db, Number(run?.["track_run_id"]), 0, 40 * 16_000);
      }),
    );
    await waitUntil(
      () =>
        !existsSync(join(root, callName, "annotation-001-m01.mp4")) &&
        !existsSync(join(root, callName, "annotation-001-m02.mp4")),
    );
    // The helpers running are told, by its start alone.
    expect(main.posted).toContainEqual({ type: "annotate-forget", startUs: us(12) });
  });

  it("forgets one annotation of a call, never the next one begun afresh, nor a revision finishing late", async () => {
    const { data, runtime } = setup("granted");
    const services = await runtime.runPromise(Api);
    const { episodeId } = await seedCall(runtime);
    const root = join(data.dir, DATA_LAYOUT.annotationsDir);
    const callName = "call-1-2026-12-16T09-00-12";
    writeHelperOutput(root, `${callName}/annotation-001-r01`, ["annotation-001-m01.mp4"]);
    await services.annotation.finished({
      episodeId,
      startUs: us(12),
      endUs: us(14),
      annotation: `${callName}/annotation-001-r01`,
      final: false,
    });
    // After a forget, the helper's next annotation takes another name.
    writeHelperOutput(root, `${callName}/annotation-002-r01`, ["annotation-002-m02.mp4"], {
      startUs: us(30),
      endUs: us(34),
    });
    await services.annotation.finished({
      episodeId,
      startUs: us(30),
      endUs: us(34),
      annotation: `${callName}/annotation-002-r01`,
      final: false,
    });
    expect(await filmRows(runtime)).toHaveLength(2);
    // The first one's stretch erased (11–15 s): its film goes, the second's stays.
    await runtime.runPromise(
      Effect.map(Database, (db: Db) => {
        const run = db.statement("SELECT track_run_id FROM context_items LIMIT 1").get();
        return dropPinnedContext(db, Number(run?.["track_run_id"]), 11 * 16_000, 15 * 16_000);
      }),
    );
    await waitUntil(() => !existsSync(join(root, callName, "annotation-001-m01.mp4")));
    expect(existsSync(join(root, callName, "annotation-002-m02.mp4"))).toBe(true);
    expect(await filmRows(runtime)).toHaveLength(1);
    // A revision of the first that was finishing: its output goes, its record already gone.
    mkdirSync(join(root, callName, "annotation-001-r02"), { recursive: true });
    writeFileSync(join(root, callName, "annotation-001-r02", "annotation.json"), "{}");
    await services.annotation.finished({
      episodeId,
      startUs: us(12),
      endUs: us(20),
      annotation: `${callName}/annotation-001-r02`,
      final: false,
    });
    expect(existsSync(join(root, callName, "annotation-001-r02"))).toBe(false);
    expect(await filmRows(runtime)).toHaveLength(1);
  });

  it("forgets a removed card once no ⌘Z can show it again", async () => {
    const { data, runtime } = setup("granted");
    const services = await runtime.runPromise(Api);
    const { episodeId } = await seedCall(runtime);
    const root = join(data.dir, DATA_LAYOUT.annotationsDir);
    const callName = "call-1-2026-12-16T09-00-12";
    writeHelperOutput(root, `${callName}/annotation-001-r01`, ["annotation-001-m01.mp4"]);
    await services.annotation.finished({
      episodeId,
      startUs: us(12),
      endUs: us(14),
      annotation: `${callName}/annotation-001-r01`,
      final: false,
    });
    const itemId = Number((await filmRows(runtime))[0]?.["id"]);
    await services.context.remove({ itemId });
    // While a ⌘Z holds it, it stays (hidden); once none does, it goes for good.
    await runtime.runPromise(
      Effect.map(Annotations, (annotations) =>
        annotations.forgetRemoved(new Set([annotationKey(itemId, us(12))])),
      ),
    );
    expect(await filmRows(runtime)).toHaveLength(1);
    // A deletion clears the history: the hidden card goes for good.
    await runtime.runPromise(
      Effect.map(Annotations, (annotations) => annotations.forgetRemoved(new Set())),
    );
    expect(await filmRows(runtime)).toHaveLength(0);
  });

  it("never makes again a card whose stretch was forgotten during the call", async () => {
    const { data, runtime } = setup("granted");
    const services = await runtime.runPromise(Api);
    const { episodeId } = await seedCall(runtime);
    const root = join(data.dir, DATA_LAYOUT.annotationsDir);
    const callName = "call-1-2026-12-16T09-00-12";
    const first = { episodeId, startUs: us(12), endUs: us(14) };
    writeHelperOutput(root, `${callName}/annotation-001-r01`, ["annotation-001-m01.mp4"]);
    await services.annotation.finished({
      ...first,
      annotation: `${callName}/annotation-001-r01`,
      final: false,
    });
    // « Effacer les N dernières minutes » over the stretch it was pinned to.
    await runtime.runPromise(
      Effect.map(Database, (db: Db) => {
        const run = db.statement("SELECT track_run_id FROM context_items").get();
        return dropPinnedContext(db, Number(run?.["track_run_id"]), 0, 40 * 16_000);
      }),
    );
    expect(await filmRows(runtime)).toHaveLength(0);
    // The next revision holds every moment's film: it makes no card, and nothing waits for ⌘Z.
    const { call } = writeHelperOutput(root, `${callName}/annotation-001-r02`, [
      "annotation-001-m01.mp4",
      "annotation-001-m02.mp4",
    ]);
    await services.annotation.finished({
      ...first,
      endUs: us(30),
      annotation: `${callName}/annotation-001-r02`,
      final: true,
    });
    expect(await filmRows(runtime)).toHaveLength(0);
    expect(existsSync(call)).toBe(false);
  });

  it("checks the default draw key at start: a dictation on right ⌃ moves it to left ⌃", async () => {
    const { data, runtime } = setup("granted");
    const services = await runtime.runPromise(Api);
    await services.annotation.setEnabled({ enabled: true });
    const base = (await services.dictation.status()).settings;
    // No draw key stored: the default. The dictation takes right ⌃ afterwards, behind its back
    // (stored as an older build would have, when ⇧ was the default).
    await runtime.runPromise(
      Effect.map(Database, (db: Db) => {
        db.statement("DELETE FROM settings WHERE key = 'annotate.drawKey'").run();
        setDictationSettings(
          db,
          { ...base, enabled: true, shortcuts: [{ kind: "key", key: "right-control" }] },
          Date.now(),
        );
      }),
    );
    await runtime.dispose();
    const again = makeCoreRuntime(
      data.config({ annotateBinary: fakeHelper(data.dir, "granted") }),
      recordingMain(),
      captureOptions(data),
    );
    cleanups.push(() => again.dispose());
    const restarted = await again.runPromise(Api);
    expect((await restarted.annotation.status()).drawKey).toBe("left-control");
  });
});

describe("annotations in core", () => {
  it("turns on once Screen Recording is granted, and tells main", async () => {
    const { main, runtime } = setup("granted");
    const services = await runtime.runPromise(Api);
    const last = () => main.posted.filter((m) => m.type === "annotate").at(-1);
    expect(last()).toEqual({
      type: "annotate",
      enabled: false,
      excludedBundleIds: [],
      drawKey: "control",
    });
    expect(await services.annotation.status()).toEqual({
      enabled: false,
      screen: "granted",
      drawKey: "control",
      fnKey: null,
      zoomScroll: false,
    });
    expect(await services.annotation.setEnabled({ enabled: true })).toEqual({
      enabled: true,
      screen: "granted",
      drawKey: "control",
      fnKey: null,
      zoomScroll: false,
    });
    expect(last()).toEqual({
      type: "annotate",
      enabled: true,
      excludedBundleIds: [],
      drawKey: "control",
    });
    expect(await services.annotation.setEnabled({ enabled: false })).toEqual({
      enabled: false,
      screen: "granted",
      drawKey: "control",
      fnKey: null,
      zoomScroll: false,
    });
    expect(last()).toEqual({
      type: "annotate",
      enabled: false,
      excludedBundleIds: [],
      drawKey: "control",
    });
  });

  it("stays off while Screen Recording is refused, and opens its pane", async () => {
    const { main, runtime } = setup("refused");
    const services = await runtime.runPromise(Api);
    expect(await services.annotation.setEnabled({ enabled: true })).toEqual({
      enabled: false,
      screen: "refused",
      drawKey: "control",
      fnKey: null,
      zoomScroll: false,
    });
    expect(main.posted.filter((m) => m.type === "annotate").at(-1)).toEqual({
      type: "annotate",
      enabled: false,
      excludedBundleIds: [],
      drawKey: "control",
    });
    await services.annotation.openScreenSettings();
    expect(main.posted.at(-1)).toEqual({ type: "open-privacy-settings", pane: "system-audio" });
  });

  it("without a helper in this build, stays off", async () => {
    const { runtime } = setup();
    const services = await runtime.runPromise(Api);
    expect(await services.annotation.setEnabled({ enabled: true })).toEqual({
      enabled: false,
      screen: "unknown",
      drawKey: "control",
      fnKey: null,
      zoomScroll: false,
    });
  });

  it("adopts a finished annotation, its files kept, the helper's folder emptied, the film expiring", async () => {
    const { data, runtime } = setup();
    const services = await runtime.runPromise(Api);
    const { episodeId, trackRunId } = await seedCall(runtime);
    const root = join(data.dir, DATA_LAYOUT.annotationsDir);
    const name = "call-1-2026-12-16T09-00-12/annotation-001";
    const { call } = writeHelperOutput(root, name);

    await services.annotation.started({ annotation: name, episodeId, startUs: us(12) });
    await services.annotation.finished({
      annotation: name,
      episodeId,
      startUs: us(12),
      endUs: us(18),
      final: true,
    });

    expect(contextFiles(data.dir)).toHaveLength(3);
    // Empty once adopted: the call's folder goes.
    expect(existsSync(call)).toBe(false);
    const row = await runtime.runPromise(
      Effect.map(Database, (db: Db) => {
        const item = db
          .statement(
            "SELECT id, track_run_id, anchor_sample, span_start, span_end, title FROM context_items WHERE kind = 'annotation'",
          )
          .get();
        return { item, annotation: annotationOf(db, Number(item?.["id"])) };
      }),
    );
    expect(row.item?.["track_run_id"]).toBe(trackRunId);
    expect(row.item?.["anchor_sample"]).toBe(12 * 16_000);
    expect(row.item?.["span_end"]).toBe(18 * 16_000);
    expect(row.item?.["title"]).toBe("Annotation");
    expect(row.annotation?.files.map((file) => `${file.role} ${file.name}`).toSorted()).toEqual([
      "film ../piece-001.mp4",
      "frame frames/frame-01.jpg",
      "sheet contact-sheet.jpg",
    ]);
    // The conversation lists it, with its film, keyframe and sheet.
    expect((await services.episodes.get({ episodeId })).context.map((item) => item.kind)).toEqual([
      "annotation",
    ]);
    const itemId = Number(row.item?.["id"]);
    const shown = () =>
      runtime.runPromise(
        Effect.map(Database, (db: Db) => {
          const item = getContextItem(db, itemId);
          if (item === null) throw new Error("no item");
          return contextItemOf(db, item);
        }),
      );
    // Shown, it carries its film, its keyframe and its sheet as context URLs.
    const view = await shown();
    expect(view.kind).toBe("annotation");
    expect(view.annotation).toMatchObject({
      durationMs: 6_000,
      filmExpired: false,
      pieces: [{ startMs: 0, durationMs: 6_000 }],
      keyframes: [{ index: 1, tMs: 0, said: null }],
      marks: [{ shape: "mark", tMs: 0, description: "circled region x 0.30–0.41, y 0.25–0.32" }],
    });
    const store = await runtime.runPromise(ContextStore);
    const read = (url: string | null | undefined) => {
      const target = parseContextMediaUrl(url ?? "");
      if (target === null) throw new Error(`not a context URL: ${url}`);
      return store.read({
        type: "context-read",
        requestId: 1,
        ...target,
        range: { kind: "range", start: 0, end: null },
      });
    };
    const piece = view.annotation?.pieces[0]?.url;
    const film = await read(piece);
    expect(film.type === "media-bytes" && film.mediaType).toBe("video/mp4");
    expect(film.type === "media-bytes" && Buffer.from(film.bytes).toString()).toBe("film bytes");
    const sheet = await read(view.annotation?.sheet);
    expect(sheet.type === "media-bytes" && sheet.mediaType).toBe("image/jpeg");

    // An agent reads the sheet, a keyframe, and Hex's summary; the film never.
    const annotations = await runtime.runPromise(Annotations);
    const decoded = (data: string | undefined) => Buffer.from(data ?? "", "base64").toString();
    const forAgent = await annotations.forAgent(itemId, episodeId, {});
    expect(forAgent.image?.mediaType).toBe("image/jpeg");
    expect(decoded(forAgent.image?.data)).toBe("sheet bytes");
    const got = await services.context.get({ itemId, frame: 1 });
    expect(got.image?.mediaType).toBe("image/jpeg");
    expect(got.content?.text).toContain("#1 (0:00)");
    expect(got.item.annotation?.keyframes).toHaveLength(1);
    expect(forAgent.text).toBe(
      "Annotation, 0:06\n\n#1 (0:00)\n\nMarks:\n- circled region x 0.30–0.41, y 0.25–0.32\n",
    );
    expect(decoded((await annotations.forAgent(itemId, episodeId, { frame: 1 })).image?.data)).toBe(
      "frame bytes",
    );
    expect(await annotations.forAgent(itemId, episodeId, { frame: 2 })).toMatchObject({
      image: null,
      text: expect.stringMatching(/^No keyframe 2\./u),
    });
    expect((await annotations.forAgent(itemId, episodeId, { zoomAt: 1_000 })).text).toMatch(
      /^No zoom in this build\./u,
    );

    // Seven days later the film goes; the keyframe and the sheet stay.
    await runtime.runPromise(
      Effect.map(Database, (db: Db) =>
        db
          .statement("UPDATE context_items SET created_at_ms = ? WHERE kind = 'annotation'")
          .run(Date.now() - 8 * 86_400_000),
      ),
    );
    expect(await annotations.expireFilms()).toBe(1);
    expect(contextFiles(data.dir)).toHaveLength(2);
    const expired = await shown();
    expect(expired.annotation).toMatchObject({ filmExpired: true, pieces: [] });
    expect(expired.annotation?.keyframes[0]?.image).toMatch(/^sondine-media:\/\/context\//u);
    expect((await read(piece)).type).toBe("media-failed");
    expect((await annotations.forAgent(itemId, episodeId, { zoomAt: 1_000 })).text).toMatch(
      /^No zoom: the film has expired/u,
    );
  });

  it("refuses an annotation whose episode holds no microphone audio there, and collects its files", async () => {
    const { data, runtime } = setup();
    const services = await runtime.runPromise(Api);
    const { episodeId } = await seedCall(runtime);
    const root = join(data.dir, DATA_LAYOUT.annotationsDir);
    const name = "call-1-2026-12-16T09-00-12/annotation-001";
    writeHelperOutput(root, name);
    await runtime.runPromise(
      Effect.map(Database, (db: Db) => db.statement("DELETE FROM chunks").run()),
    );
    await services.annotation.finished({
      annotation: name,
      episodeId,
      startUs: us(12),
      endUs: us(18),
      final: true,
    });
    expect(contextFiles(data.dir)).toHaveLength(0);
  });

  it("says what was said over an annotation", async () => {
    const { runtime } = setup();
    const services = await runtime.runPromise(Api);
    const { episodeId } = await seedCall(runtime);
    expect(await services.annotation.words({ episodeId, fromUs: us(12), toUs: us(18) })).toEqual({
      segments: [],
      words: [],
      estimated: false,
    });
  });
});
