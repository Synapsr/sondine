import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { UndoHistory } from "./undo-history";
import {
  annotationDrawKey,
  annotationFile,
  annotationOf,
  annotationsWithFilm,
  annotationWords,
  continuousAtSample,
  expireAnnotationFilm,
  annotationFilmNames,
  growAnnotation,
  callAnnotationOf,
  callAnnotationForgotten,
  onCallAnnotationForgotten,
  removedAnnotationsOutside,
  annotationKey,
  callTrackRunOf,
  fillAnnotationWallStarts,
  wallAtContinuous,
  wallAtSample,
  recordRevision,
  annotationFilmUpAtMs,
  ANNOTATION_FILM_MS,
  heardWords,
  wholeWords,
  planAnnotationAnchor,
  replaceAnnotationKeyframes,
  sampleAtContinuous,
  setAnnotationDrawKey,
  type AnnotationFile,
} from "./annotations";
import {
  addContextItems,
  dropPinnedContext,
  getContextItem,
  hideAnnotation,
  listContextItems,
  referencedContextFiles,
  removeContextItem,
  showAnnotation,
  unpinContextItem,
} from "./context-items";
import { searchEpisodes } from "./search";
import { createChatDiscussion, recordChatReads, staleChatDiscussions } from "./chat";
import { prepareExportCopy } from "./backup";
import { openDatabase } from "./database";
import { join } from "node:path";
import { deleteEpisode } from "./delete-episode";
import { openSpeechRegion, upsertTrackRun } from "./capture-import";
import { publishAnalysis } from "./publish";
import {
  at,
  seedEpisode,
  seedTrackRun,
  segment,
  startRun,
  t0,
  tempDatabase,
  type TempDatabase,
} from "./test-helpers";

let temp: TempDatabase;
beforeEach(() => {
  temp = tempDatabase();
});
afterEach(() => temp.cleanup());

/** The run's continuous clock: sample 0 at 5,000 s, chunks of 2 s over [0, seconds). */
const CLOCK_US = 5_000_000_000;
function chunks(trackRunId: number, seconds: number, wallShiftMs = 0, clockShiftUs = 0) {
  const file = Number(
    temp.db
      .statement(
        `INSERT INTO spool_files (track_run_id, seq, rel_path, sample_start, committed_bytes, state,
           created_wall_ms) VALUES (?, 1, ?, 0, 0, 'open', ?) RETURNING id`,
      )
      .get(trackRunId, `spool/${trackRunId}.pcm`, t0)?.["id"],
  );
  for (let start = 0; start < seconds; start += 2) {
    temp.db
      .statement(
        `INSERT INTO chunks (spool_file_id, track_run_id, byte_offset, byte_length, sample_start,
           sample_count, continuous_us, wall_ms, crc32) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      )
      .run(
        file,
        trackRunId,
        at(start) * 2,
        at(2) * 2,
        at(start),
        at(2),
        CLOCK_US + clockShiftUs + start * 1_000_000,
        t0 + start * 1000 + wallShiftMs,
      );
  }
}

const us = (seconds: number) => CLOCK_US + seconds * 1_000_000;

const files: AnnotationFile[] = [
  {
    name: "../piece-001.mp4",
    role: "film",
    sha256: "a".repeat(64),
    bytes: 1_000,
    mediaType: "video/mp4",
  },
  {
    name: "frames/frame-01.jpg",
    role: "frame",
    sha256: "b".repeat(64),
    bytes: 100,
    mediaType: "image/jpeg",
  },
  {
    name: "contact-sheet.jpg",
    role: "sheet",
    sha256: "c".repeat(64),
    bytes: 200,
    mediaType: "image/jpeg",
  },
];

function annotate(episodeId: number, from = 12, to = 18) {
  const anchor = planAnnotationAnchor(temp.db, { episodeId, startUs: us(from), endUs: us(to) });
  if (anchor === null) throw new Error("no anchor");
  const added = addContextItems(temp.db, {
    anchor,
    origin: "app",
    nowMs: t0 + 20_000,
    items: [
      {
        kind: "annotation",
        name: "Annotation",
        annotation: { startUs: us(from), endUs: us(to), manifest: "{}", record: "{}", files },
      },
    ],
  });
  if (!added.ok) throw new Error("refused");
  return { anchor, itemId: added.itemIds[0] ?? 0 };
}

describe("annotations (ADR 065)", () => {
  it("maps the continuous clock to the run's samples", () => {
    const { trackRunId } = seedEpisode(temp.db, [[10, 40]]);
    chunks(trackRunId, 40);
    expect(sampleAtContinuous(temp.db, trackRunId, CLOCK_US + 13_500_000)).toBe(at(13.5));
    expect(sampleAtContinuous(temp.db, trackRunId, CLOCK_US - 1_000_000)).toBe(0);
    expect(sampleAtContinuous(temp.db, 999, CLOCK_US)).toBeNull();
  });

  it("is pinned on the microphone over the stretch it was filmed", () => {
    const { episodeId, trackRunId } = seedEpisode(temp.db, [[10, 40]]);
    chunks(trackRunId, 40);
    const { anchor, itemId } = annotate(episodeId);
    expect(anchor).toEqual({
      episodeId,
      trackRunId,
      anchorSample: at(12),
      span: { start: at(12), end: at(18) },
    });
    const row = annotationOf(temp.db, itemId);
    expect(row?.startUs).toBe(us(12));
    expect(row?.files.map((file) => file.name)).toEqual(
      ["contact-sheet.jpg", "../piece-001.mp4", "frames/frame-01.jpg"].toSorted((a, b) => {
        const role = (name: string) => files.find((file) => file.name === name)?.role ?? "";
        return role(a).localeCompare(role(b)) || a.localeCompare(b);
      }),
    );
    expect(annotationFile(temp.db, itemId, "frames/frame-01.jpg")?.mediaType).toBe("image/jpeg");
    expect(referencedContextFiles(temp.db)).toEqual(new Set(files.map((file) => file.sha256)));
  });

  it("starting in a silence, takes the nearest audio of the episode", () => {
    const { episodeId, trackRunId } = seedEpisode(temp.db, [
      [10, 20],
      [30, 40],
    ]);
    chunks(trackRunId, 40);
    const anchor = planAnnotationAnchor(temp.db, { episodeId, startUs: us(24), endUs: us(26) });
    expect(anchor?.anchorSample).toBe(at(20) - 1);
    expect(anchor?.span.start).toBeLessThan(anchor?.span.end ?? 0);
  });

  it("refuses an episode without microphone audio on the clock", () => {
    const { episodeId } = seedEpisode(temp.db, [[10, 40]]);
    expect(planAnnotationAnchor(temp.db, { episodeId, startUs: us(12), endUs: us(18) })).toBeNull();
  });

  it("goes with its item, and its files with it", () => {
    const { episodeId, trackRunId } = seedEpisode(temp.db, [[10, 40]]);
    chunks(trackRunId, 40);
    const { itemId } = annotate(episodeId);
    expect(removeContextItem(temp.db, itemId)).toBe(true);
    expect(annotationOf(temp.db, itemId)).toBeNull();
    expect(referencedContextFiles(temp.db).size).toBe(0);
    const again = annotate(episodeId);
    deleteEpisode(temp.db, episodeId, { origin: "app", nowMs: t0 + 60_000 });
    expect(annotationOf(temp.db, again.itemId)).toBeNull();
  });

  it("loses its film when it expires, and keeps its frames, sheet and manifest", () => {
    const { episodeId, trackRunId } = seedEpisode(temp.db, [[10, 40]]);
    chunks(trackRunId, 40);
    const { itemId } = annotate(episodeId);
    expect(annotationsWithFilm(temp.db).map((row) => row.itemId)).toEqual([itemId]);
    expect(expireAnnotationFilm(temp.db, itemId, t0 + 1)).toBe(true);
    expect(expireAnnotationFilm(temp.db, itemId, t0 + 2)).toBe(false);
    const row = annotationOf(temp.db, itemId);
    expect(row?.filmExpiredAtMs).toBe(t0 + 1);
    expect(row?.files.map((file) => file.role).toSorted()).toEqual(["frame", "sheet"]);
    expect(annotationsWithFilm(temp.db)).toEqual([]);
    expect(referencedContextFiles(temp.db).has("a".repeat(64))).toBe(false);
  });

  it("takes new keyframes and a new sheet, and keeps its film", () => {
    const { episodeId, trackRunId } = seedEpisode(temp.db, [[10, 40]]);
    chunks(trackRunId, 40);
    const { itemId } = annotate(episodeId);
    const next: AnnotationFile[] = [
      {
        name: "frames/frame-01.jpg",
        role: "frame",
        sha256: "d".repeat(64),
        bytes: 1,
        mediaType: "image/jpeg",
      },
      {
        name: "frames/frame-02.jpg",
        role: "frame",
        sha256: "e".repeat(64),
        bytes: 1,
        mediaType: "image/jpeg",
      },
      {
        name: "contact-sheet.jpg",
        role: "sheet",
        sha256: "f".repeat(64),
        bytes: 1,
        mediaType: "image/jpeg",
      },
    ];
    expect(
      replaceAnnotationKeyframes(temp.db, { itemId, manifest: '{"again":true}', files: next }),
    ).toBe(true);
    const row = annotationOf(temp.db, itemId);
    expect(row?.manifest).toBe('{"again":true}');
    expect(row?.files.map((file) => file.sha256).toSorted()).toEqual(
      ["a", "d", "e", "f"].map((c) => c.repeat(64)),
    );
    expect(replaceAnnotationKeyframes(temp.db, { itemId: 999, manifest: "{}", files: next })).toBe(
      false,
    );
  });

  it("says what was said over it, in ms from its start, words timed by their segment", () => {
    const { episodeId, trackRunId } = seedEpisode(temp.db, [[10, 40]]);
    chunks(trackRunId, 40);
    expect(continuousAtSample(temp.db, trackRunId, at(13))).toBe(us(13));
    const runId = startRun(temp.db, episodeId, "asr");
    publishAnalysis(temp.db, {
      episodeId,
      stage: "asr",
      runId,
      inputGeneration: 1,
      segments: [
        segment(trackRunId, 10, 11, "bonjour"),
        {
          ...segment(trackRunId, 14, 16, "regardez ici"),
          words: [
            { charStart: 0, charEnd: 8, startMs: 0, endMs: 600, confidence: null },
            { charStart: 9, charEnd: 12, startMs: 800, endMs: 1_200, confidence: null },
          ],
        },
        segment(trackRunId, 30, 31, "plus tard"),
      ],
      turns: [],
    });
    const said = annotationWords(temp.db, { episodeId, fromUs: us(12), toUs: us(18) });
    expect(said.segments).toEqual([{ t0: 2_000, t1: 4_000, text: "regardez ici" }]);
    expect(said.words).toEqual([
      { t0: 2_000, t1: 2_600, text: "regardez" },
      { t0: 2_800, t1: 3_200, text: "ici" },
    ]);
    expect(said.estimated).toBe(false);
    const early = annotationWords(temp.db, { episodeId, fromUs: us(9), toUs: us(12) });
    expect(early).toEqual({
      segments: [{ t0: 1_000, t1: 2_000, text: "bonjour" }],
      words: [],
      estimated: true,
    });
  });

  it("hears the microphone's live words on the continuous clock, spread when untimed", () => {
    const { episodeId, trackRunId } = seedEpisode(temp.db, [[10, 40]]);
    chunks(trackRunId, 40);
    const live = [
      {
        ...segment(trackRunId, 14, 16, "regarde ici"),
        words: [
          { charStart: 0, charEnd: 7, startMs: 0, endMs: 600, confidence: null },
          { charStart: 8, charEnd: 11, startMs: 800, endMs: 1_200, confidence: null },
        ],
      },
      segment(trackRunId, 20, 22, "look here"),
    ];
    expect(heardWords(temp.db, episodeId, live, 0)).toEqual([
      { startUs: us(14), endUs: us(14.6), text: "regarde" },
      { startUs: us(14.8), endUs: us(15.2), text: "ici" },
      { startUs: us(20), endUs: us(21), text: "look" },
      { startUs: us(21), endUs: us(22), text: "here" },
    ]);
    // Only what ends after a time.
    expect(heardWords(temp.db, episodeId, live, us(20.5)).map((word) => word.text)).toEqual([
      "look",
      "here",
    ]);
    expect(heardWords(temp.db, episodeId, live, us(21.5)).map((word) => word.text)).toEqual([
      "here",
    ]);
    // The far side speaks over 19.5–23 s: what the microphone heard then is taken for its echo.
    const far = upsertTrackRun(temp.db, {
      uid: "tap-far",
      trackKey: "app:us.zoom.xos",
      sourceKind: "app",
      app: { bundleId: "us.zoom.xos", name: "zoom.us", seenAtMs: t0 },
      startedWallMs: t0,
      nowMs: t0,
    }).trackRunId;
    chunks(far, 40);
    const region = openSpeechRegion(temp.db, {
      trackRunId: far,
      sampleStart: at(19.5),
      wallStartMs: t0 + 19_500,
      vadVersion: "silero-6.2",
    }).speechRegionId;
    if (region === null) throw new Error("no region");
    temp.db
      .statement(
        `INSERT INTO episode_regions (episode_id, speech_region_id, grouping_version, slice_sample_start)
         VALUES (?, ?, 'g1', ?)`,
      )
      .run(episodeId, region, at(19.5));
    // Still open: until it closes, it goes on.
    expect(heardWords(temp.db, episodeId, live, 0).map((word) => word.text)).toEqual([
      "regarde",
      "ici",
    ]);
  });

  it("keeps the draw key: ⌃ by default (Téo's choice), another, none", () => {
    expect(annotationDrawKey(temp.db)).toBe("control");
    setAnnotationDrawKey(temp.db, "right-option", t0);
    expect(annotationDrawKey(temp.db)).toBe("right-option");
    setAnnotationDrawKey(temp.db, null, t0);
    expect(annotationDrawKey(temp.db)).toBeNull();
  });

  it("joins Parakeet's pieces of words into whole words, timed over them", () => {
    // What Parakeet gave for « Regarde ici ou ici, » (its tokens, 2026-12-16).
    const text = "Regarde ici ou ici,";
    const pieces = [
      { charStart: 0, charEnd: 3, startMs: 0, endMs: 100 },
      { charStart: 3, charEnd: 5, startMs: 100, endMs: 200 },
      { charStart: 5, charEnd: 7, startMs: 200, endMs: 320 },
      { charStart: 8, charEnd: 11, startMs: 400, endMs: 640 },
      { charStart: 12, charEnd: 14, startMs: 700, endMs: 800 },
      { charStart: 15, charEnd: 18, startMs: 850, endMs: 1_000 },
      { charStart: 18, charEnd: 19, startMs: 1_000, endMs: 1_000 },
    ];
    expect(wholeWords(text, pieces)).toEqual([
      { text: "Regarde", startMs: 0, endMs: 320 },
      { text: "ici", startMs: 400, endMs: 640 },
      { text: "ou", startMs: 700, endMs: 800 },
      { text: "ici,", startMs: 850, endMs: 1_000 },
    ]);
  });

  it("films « peut-être » as one word, DiCoW's two timed words under it (ADR 067)", () => {
    expect(
      wholeWords("Il est peut-être là.", [
        { charStart: 0, charEnd: 2, startMs: 0, endMs: 200 },
        { charStart: 3, charEnd: 6, startMs: 200, endMs: 500 },
        { charStart: 7, charEnd: 12, startMs: 500, endMs: 800 },
        { charStart: 12, charEnd: 16, startMs: 800, endMs: 1_100 },
        { charStart: 17, charEnd: 20, startMs: 1_100, endMs: 1_500 },
      ]),
    ).toEqual([
      { text: "Il", startMs: 0, endMs: 200 },
      { text: "est", startMs: 200, endMs: 500 },
      { text: "peut-être", startMs: 500, endMs: 1_100 },
      { text: "là.", startMs: 1_100, endMs: 1_500 },
    ]);
  });

  it("grows a call's one annotation by a moment, never brings back a removed one", () => {
    const { episodeId, trackRunId } = seedEpisode(temp.db, [[10, 40]]);
    chunks(trackRunId, 40);
    const { itemId } = annotate(episodeId, 12, 18);
    const moment2: AnnotationFile[] = [
      { ...(files[0] as AnnotationFile) },
      {
        name: "../annotation-001-m02.mp4",
        role: "film",
        sha256: "d".repeat(64),
        bytes: 2_000,
        mediaType: "video/mp4",
      },
      {
        name: "frames/frame-02.jpg",
        role: "frame",
        sha256: "e".repeat(64),
        bytes: 100,
        mediaType: "image/jpeg",
      },
      {
        name: "contact-sheet.jpg",
        role: "sheet",
        sha256: "f".repeat(64),
        bytes: 200,
        mediaType: "image/jpeg",
      },
    ];
    expect(
      growAnnotation(temp.db, {
        itemId,
        endUs: us(30),
        manifest: '{"v":2}',
        record: '{"name":"annotation-001-r02.json"}',
        files: moment2,
      }),
    ).toBe("grown");
    expect(annotationFilmNames(temp.db, itemId)).toEqual([
      "../annotation-001-m02.mp4",
      "../piece-001.mp4",
    ]);
    const row = annotationOf(temp.db, itemId);
    expect(row?.endUs).toBe(us(30));
    expect(row?.manifest).toBe('{"v":2}');
    expect(row?.files.filter((file) => file.role === "frame").map((file) => file.name)).toEqual([
      "frames/frame-02.jpg",
    ]);
    const span = temp.db
      .statement("SELECT span_start, span_end FROM context_items WHERE id = ?")
      .get(itemId);
    expect(span).toEqual({ span_start: at(12), span_end: at(30) });
    // A revision finished late (r01 after r02) changes nothing, checked as it is written.
    expect(
      growAnnotation(temp.db, {
        itemId,
        endUs: us(20),
        manifest: '{"v":1}',
        record: '{"name":"annotation-001-r01.json"}',
        files: [],
      }),
    ).toBe("stale");
    expect(annotationOf(temp.db, itemId)?.manifest).toBe('{"v":2}');
    // Found again after a restart: the episode's annotation starting where it starts.
    expect(callAnnotationOf(temp.db, episodeId, us(12))).toBe(itemId);
    expect(callAnnotationOf(temp.db, episodeId, us(13))).toBeNull();
    // Its conversation regrouped since: still found by its start.
    expect(callAnnotationOf(temp.db, episodeId + 1, us(12))).toBe(itemId);
    removeContextItem(temp.db, itemId);
    expect(
      growAnnotation(temp.db, {
        itemId,
        endUs: us(35),
        manifest: "{}",
        record: '{"name":"annotation-001-r03.json"}',
        files: moment2,
      }),
    ).toBe("gone");
  });

  it("never brings back a film that went: a private zone took it during the call", () => {
    const { episodeId, trackRunId } = seedEpisode(temp.db, [[10, 40]]);
    chunks(trackRunId, 40);
    const { itemId } = annotate(episodeId, 12, 18);
    expect(expireAnnotationFilm(temp.db, itemId, t0 + 30_000)).toBe(true);
    expect(
      growAnnotation(temp.db, {
        itemId,
        endUs: us(30),
        manifest: '{"v":2}',
        record: '{"name":"annotation-001-r02.json"}',
        files: [
          {
            name: "../annotation-001-m02.mp4",
            role: "film",
            sha256: "d".repeat(64),
            bytes: 2_000,
            mediaType: "video/mp4",
          },
          {
            name: "contact-sheet.jpg",
            role: "sheet",
            sha256: "f".repeat(64),
            bytes: 200,
            mediaType: "image/jpeg",
          },
        ],
      }),
    ).toBe("grown");
    expect(annotationFilmNames(temp.db, itemId)).toEqual([]);
    expect(annotationOf(temp.db, itemId)?.filmExpiredAtMs).toBe(t0 + 30_000);
    expect(annotationsWithFilm(temp.db)).toEqual([]);
  });

  it("never lets keyframes made again cross a newer revision", () => {
    const { episodeId, trackRunId } = seedEpisode(temp.db, [[10, 40]]);
    chunks(trackRunId, 40);
    const { itemId } = annotate(episodeId, 12, 18);
    // Made from a record the card no longer holds: nothing changes.
    expect(
      replaceAnnotationKeyframes(temp.db, {
        itemId,
        manifest: '{"v":9}',
        files: [],
        record: '{"r":1}',
      }),
    ).toBe(false);
    expect(annotationOf(temp.db, itemId)?.manifest).toBe("{}");
    expect(
      replaceAnnotationKeyframes(temp.db, { itemId, manifest: '{"v":9}', files: [], record: "{}" }),
    ).toBe(true);
  });

  it("hides a removed card everywhere, keeps it growing, shows it again as it is now", () => {
    const { episodeId, trackRunId } = seedEpisode(temp.db, [[10, 40]]);
    chunks(trackRunId, 40);
    const { itemId } = annotate(episodeId, 12, 18);
    temp.db
      .statement("UPDATE context_annotations SET record = ? WHERE item_id = ?")
      .run('{"name":"annotation-001-r01.json"}', itemId);
    expect(hideAnnotation(temp.db, itemId, t0)).toBe(true);
    expect(listContextItems(temp.db, episodeId)).toEqual([]);
    expect(getContextItem(temp.db, itemId)).toBeNull();
    expect(
      searchEpisodes(temp.db, "Annotation", { limit: 10, offset: 0, prefix: true }).total,
    ).toBe(0);
    // Its call goes on: a moment more, hidden. Nothing is held anywhere but in its own rows.
    expect(
      growAnnotation(temp.db, {
        itemId,
        endUs: us(30),
        manifest: '{"v":2}',
        record: '{"name":"annotation-001-r02.json"}',
        files: [],
      }),
    ).toBe("grown");
    expect(showAnnotation(temp.db, itemId)).toBe(true);
    expect(listContextItems(temp.db, episodeId).map((item) => item.id)).toEqual([itemId]);
    expect(annotationOf(temp.db, itemId)?.endUs).toBe(us(30));
    expect(
      searchEpisodes(temp.db, "Annotation", { limit: 10, offset: 0, prefix: true }).total,
    ).toBe(1);
    // Past any ⌘Z it goes for good.
    hideAnnotation(temp.db, itemId, t0);
    expect(removedAnnotationsOutside(temp.db, new Set([annotationKey(itemId, us(12))]))).toEqual(
      [],
    );
    // Held by an id that came back as another's (another start): not it.
    expect(removedAnnotationsOutside(temp.db, new Set([annotationKey(itemId, us(99))]))).toEqual([
      itemId,
    ]);
    expect(removedAnnotationsOutside(temp.db, new Set())).toEqual([itemId]);
  });

  it("forgets a call's annotation for good, by its start, and tells who removes its film", () => {
    const { episodeId, trackRunId } = seedEpisode(temp.db, [[10, 40]]);
    chunks(trackRunId, 40);
    const { itemId } = annotate(episodeId, 12, 18);
    temp.db
      .statement("UPDATE context_annotations SET record = ? WHERE item_id = ?")
      .run('{"name":"annotation-001-r02.json"}', itemId);
    const told: number[] = [];
    const stop = onCallAnnotationForgotten((startUs) => told.push(startUs));
    // Removed (hidden) first, then its stretch dropped: forgotten all the same.
    hideAnnotation(temp.db, itemId, t0);
    expect(dropPinnedContext(temp.db, trackRunId, at(11), at(20))).toBe(1);
    stop();
    expect(told).toEqual([us(12)]);
    expect(annotationOf(temp.db, itemId)).toBeNull();
    expect(callAnnotationForgotten(temp.db, us(12))).toBe(true);
    expect(callAnnotationForgotten(temp.db, us(13))).toBe(false);
  });

  it("forgets an annotation a stretch of which was forgotten as it grew", () => {
    const { episodeId, trackRunId } = seedEpisode(temp.db, [[10, 40]]);
    chunks(trackRunId, 40);
    const { itemId } = annotate(episodeId, 12, 18);
    temp.db
      .statement("UPDATE context_annotations SET record = ? WHERE item_id = ?")
      .run('{"name":"annotation-001-r01.json"}', itemId);
    // « Effacer les 5 dernières minutes » over 25–30 s, before the moment ending at 28 s came.
    temp.db
      .statement(
        `INSERT INTO deleted_ranges (scope, track_run_id, sample_start, sample_end, wall_start_ms, wall_end_ms, origin, created_at_ms)
         VALUES ('track_run', ?, ?, ?, ?, ?, 'app', ?)`,
      )
      .run(trackRunId, at(25), at(30), t0 + 25_000, t0 + 30_000, t0);
    expect(
      growAnnotation(temp.db, {
        itemId,
        endUs: us(28),
        manifest: '{"v":2}',
        record: '{"name":"annotation-001-r02.json"}',
        files: [],
      }),
    ).toBe("forgotten");
    expect(annotationOf(temp.db, itemId)).toBeNull();
    expect(callAnnotationForgotten(temp.db, us(12))).toBe(true);
  });

  it("never lets ⌘Z of a pin overwrite a card that grew, nor a growth refuse an unrelated ⌘Z", () => {
    const { episodeId, trackRunId } = seedEpisode(temp.db, [[10, 40]]);
    chunks(trackRunId, 40);
    const { itemId } = annotate(episodeId, 12, 18);
    const history = new UndoHistory(temp.db, { now: () => t0 + 40_000 });
    const scope = { level: "assertions" as const, episodeIds: [episodeId], personIds: [] };
    history.track("context", scope, () =>
      unpinContextItem(temp.db, { itemId, nowMs: t0 + 30_000 }),
    );
    // A note, then a moment more on the card: the note's ⌘Z is not refused.
    history.track("context", scope, () => {
      const added = addContextItems(temp.db, {
        anchor: { episodeId, trackRunId, anchorSample: at(30), span: null },
        origin: "app",
        nowMs: t0 + 31_000,
        items: [{ kind: "note", text: "à côté" }],
      });
      return added.ok ? added.itemIds : [];
    });
    temp.db
      .statement("UPDATE context_annotations SET record = ? WHERE item_id = ?")
      .run('{"name":"annotation-001-r01.json"}', itemId);
    expect(
      growAnnotation(temp.db, {
        itemId,
        endUs: us(30),
        manifest: '{"v":2}',
        record: '{"name":"annotation-001-r02.json"}',
        files: [
          {
            name: "frames/frame-02.jpg",
            role: "frame",
            sha256: "e".repeat(64),
            bytes: 1,
            mediaType: "image/jpeg",
          },
        ],
      }),
    ).toBe("grown");
    expect(history.undo(t0 + 50_000)).toMatchObject({ outcome: "undone" });
    // ⌘Z of the unpin: pinned again, its rows as they are now, its span reaching its last moment.
    expect(history.undo(t0 + 50_001)).toMatchObject({ outcome: "undone" });
    const row = annotationOf(temp.db, itemId);
    expect(row?.endUs).toBe(us(30));
    expect(row?.files.some((file) => file.name === "frames/frame-02.jpg")).toBe(true);
    const span = temp.db
      .statement("SELECT span_start, span_end FROM context_items WHERE id = ?")
      .get(itemId);
    expect(span).toEqual({ span_start: at(12), span_end: at(30) });
  });

  it("takes a removed card for gone in discussions that read it, and out of a backup", () => {
    const { episodeId, trackRunId } = seedEpisode(temp.db, [[10, 40]]);
    chunks(trackRunId, 40);
    const { itemId } = annotate(episodeId, 12, 18);
    const id = createChatDiscussion(temp.db, {
      title: "L'annotation",
      provider: "claude",
      model: "opus",
      effort: "high",
      nowMs: t0,
    });
    recordChatReads(temp.db, id, { episodes: [], people: [], items: [itemId] });
    expect(staleChatDiscussions(temp.db)).toEqual([]);
    hideAnnotation(temp.db, itemId, t0);
    expect(staleChatDiscussions(temp.db)).toEqual([id]);
    // A backup's copy leaves it out, its rows and files' rows with it.
    const copy = join(temp.dir, "copy.db");
    temp.db.client.exec(`VACUUM INTO '${copy}'`);
    prepareExportCopy(copy, { includeAudio: true });
    const copied = openDatabase(copy, { migrate: false });
    try {
      expect(copied.statement("SELECT count(*) AS n FROM context_items").get()?.["n"]).toBe(0);
      expect(
        copied.statement("SELECT count(*) AS n FROM context_annotation_files").get()?.["n"],
      ).toBe(0);
      expect(copied.statement("PRAGMA quick_check").get()?.["quick_check"]).toBe("ok");
    } finally {
      copied.close();
    }
  });

  it("forgets an unpinned annotation when a stretch it filmed is deleted", () => {
    const { episodeId, trackRunId } = seedEpisode(temp.db, [[10, 40]]);
    chunks(trackRunId, 40);
    const { itemId } = annotate(episodeId, 12, 18);
    expect(unpinContextItem(temp.db, { itemId, nowMs: t0 + 30_000 })).toBe(true);
    // Pinned nowhere now: still what it filmed, 12–18 s, meets a stretch of 14–16 s.
    expect(dropPinnedContext(temp.db, trackRunId, at(14), at(16))).toBe(1);
    expect(annotationOf(temp.db, itemId)).toBeNull();
  });

  it("compares a deleted stretch in wall time: an episode merged across a restart, unpinned", () => {
    // One conversation over two starts of the Mac weeks apart: two microphone tracks whose
    // continuous clocks hold the same values, their wall times three weeks apart.
    const weeks = 21 * 86_400_000;
    const merged = seedEpisode(temp.db, [[10, 40]]);
    chunks(merged.trackRunId, 40);
    const later = seedEpisode(temp.db, [[10, 40]]);
    chunks(later.trackRunId, 40, weeks);
    temp.db
      .statement("UPDATE episode_regions SET episode_id = ? WHERE episode_id = ?")
      .run(merged.episodeId, later.episodeId);
    temp.db.statement("DELETE FROM episodes WHERE id = ?").run(later.episodeId);
    // The call's track is the one whose wall time is near the call's.
    expect(callTrackRunOf(temp.db, merged.episodeId, us(12), t0 + weeks + 12_000)).toBe(
      later.trackRunId,
    );
    expect(callTrackRunOf(temp.db, merged.episodeId, us(12), t0 + 12_000)).toBe(merged.trackRunId);
    // An annotation of the later call, its wall start kept at adoption.
    const anchor = planAnnotationAnchor(temp.db, {
      episodeId: merged.episodeId,
      startUs: us(12),
      endUs: us(18),
      trackRunId: later.trackRunId,
    });
    if (anchor === null) throw new Error("no anchor");
    expect(anchor.trackRunId).toBe(later.trackRunId);
    const added = addContextItems(temp.db, {
      anchor,
      origin: "app",
      nowMs: t0,
      items: [
        {
          kind: "annotation",
          name: "Annotation",
          annotation: {
            startUs: us(12),
            endUs: us(18),
            manifest: "{}",
            record: '{"name":"annotation-001-r01.json"}',
            files,
            wallStartMs: wallAtContinuous(temp.db, later.trackRunId, us(12)),
          },
        },
      ],
    });
    if (!added.ok) throw new Error("refused");
    const itemId = added.itemIds[0] ?? 0;
    // « Désépingler » moves it to the conversation's first slice, the earlier track.
    expect(unpinContextItem(temp.db, { itemId, nowMs: t0 })).toBe(true);
    // Deleting 14–16 s of the earlier track (three weeks before): not what it filmed.
    expect(dropPinnedContext(temp.db, merged.trackRunId, at(14), at(16))).toBe(0);
    expect(annotationOf(temp.db, itemId)).not.toBeNull();
    // Deleting 14–16 s of the later track: what it filmed, wherever it sits now.
    expect(dropPinnedContext(temp.db, later.trackRunId, at(14), at(16))).toBe(1);
    expect(annotationOf(temp.db, itemId)).toBeNull();
    expect(callAnnotationForgotten(temp.db, us(12))).toBe(true);
  });

  it("finds a call's card by its start when its episode went (regrouped away)", () => {
    const { episodeId, trackRunId } = seedEpisode(temp.db, [[10, 40]]);
    chunks(trackRunId, 40);
    const { itemId } = annotate(episodeId, 12, 18);
    temp.db.statement("DELETE FROM episode_regions WHERE episode_id = ?").run(episodeId);
    temp.db.statement("DELETE FROM episodes WHERE id = ?").run(episodeId);
    expect(callAnnotationOf(temp.db, episodeId, us(12))).toBe(itemId);
  });

  it("forgets as it grows a stretch erased in wall time, whatever track erased it", () => {
    const { episodeId, trackRunId } = seedEpisode(temp.db, [[10, 40]]);
    chunks(trackRunId, 40);
    const { itemId } = annotate(episodeId, 12, 18);
    temp.db
      .statement("UPDATE context_annotations SET record = ?, wall_start_ms = ? WHERE item_id = ?")
      .run('{"name":"annotation-001-r01.json"}', t0 + 12_000, itemId);
    // Erased on another track (the far side's), 25–30 s: the moment ending at 28 s meets it.
    temp.db
      .statement(
        `INSERT INTO deleted_ranges (scope, track_run_id, sample_start, sample_end, wall_start_ms, wall_end_ms, origin, created_at_ms)
         VALUES ('all', NULL, NULL, NULL, ?, ?, 'app', ?)`,
      )
      .run(t0 + 25_000, t0 + 30_000, t0);
    expect(
      growAnnotation(temp.db, {
        itemId,
        endUs: us(28),
        manifest: '{"v":2}',
        record: '{"name":"annotation-001-r02.json"}',
        files: [],
      }),
    ).toBe("forgotten");
  });

  it("never forgets a Mac's annotation when the phone's copy of the meeting is deleted", () => {
    const { episodeId, trackRunId } = seedEpisode(temp.db, [[10, 40]]);
    chunks(trackRunId, 40);
    const { itemId } = annotate(episodeId, 12, 18);
    temp.db
      .statement("UPDATE context_annotations SET wall_start_ms = ? WHERE item_id = ?")
      .run(t0 + 12_000, itemId);
    // The phone recorded the same meeting (ADR 032): its own track, the same wall times.
    const phone = seedEpisode(temp.db, [[10, 40]]);
    chunks(phone.trackRunId, 40);
    temp.db
      .statement("UPDATE track_runs SET source_kind = 'phone' WHERE id = ?")
      .run(phone.trackRunId);
    expect(dropPinnedContext(temp.db, phone.trackRunId, at(14), at(16))).toBe(0);
    expect(annotationOf(temp.db, itemId)).not.toBeNull();
  });

  it("never forgets an annotation for a site's audio a privacy rule took on another track", () => {
    const { episodeId, trackRunId } = seedEpisode(temp.db, [[10, 40]]);
    chunks(trackRunId, 40);
    const { itemId } = annotate(episodeId, 12, 18);
    temp.db
      .statement("UPDATE context_annotations SET record = ?, wall_start_ms = ? WHERE item_id = ?")
      .run('{"name":"annotation-001-r01.json"}', t0 + 12_000, itemId);
    // Chrome's track, in no conversation: a site excluded at 25–30 s (`forgetPlayedAudio`).
    const chrome = seedTrackRun(temp.db);
    const tombstone = temp.db.statement(
      `INSERT INTO deleted_ranges (scope, track_run_id, sample_start, sample_end, wall_start_ms, wall_end_ms, origin, created_at_ms)
       VALUES ('track_run', ?, ?, ?, ?, ?, 'app', ?)`,
    );
    tombstone.run(chrome, at(25), at(30), t0 + 25_000, t0 + 30_000, t0);
    expect(
      growAnnotation(temp.db, {
        itemId,
        endUs: us(28),
        manifest: '{"v":2}',
        record: '{"name":"annotation-001-r02.json"}',
        files: [],
      }),
    ).toBe("grown");
    // A passage of its own conversation's microphone deleted there: forgotten.
    tombstone.run(trackRunId, at(31), at(33), t0 + 31_000, t0 + 33_000, t0);
    expect(
      growAnnotation(temp.db, {
        itemId,
        endUs: us(34),
        manifest: '{"v":3}',
        record: '{"name":"annotation-001-r03.json"}',
        files: [],
      }),
    ).toBe("forgotten");
  });

  it("anchors on the microphone that holds the start after a change of microphone", () => {
    // The built-in microphone until 30 s, AirPods after: one conversation, two tracks.
    const builtIn = seedEpisode(temp.db, [[0, 30]]);
    chunks(builtIn.trackRunId, 30);
    const airPods = seedEpisode(temp.db, [[0, 40]]);
    chunks(airPods.trackRunId, 40, 30_000, 30_000_000);
    temp.db
      .statement("UPDATE episode_regions SET episode_id = ? WHERE episode_id = ?")
      .run(builtIn.episodeId, airPods.episodeId);
    temp.db.statement("DELETE FROM episodes WHERE id = ?").run(airPods.episodeId);
    // An annotation at 33 s: the AirPods hold it, the built-in track ended 3 s before.
    expect(callTrackRunOf(temp.db, builtIn.episodeId, us(33), t0 + 33_000)).toBe(
      airPods.trackRunId,
    );
    expect(callTrackRunOf(temp.db, builtIn.episodeId, us(12), t0 + 12_000)).toBe(
      builtIn.trackRunId,
    );
  });

  it("fills an older annotation's wall start from its call's track, near when its card was made", () => {
    const { episodeId, trackRunId } = seedEpisode(temp.db, [[10, 40]]);
    chunks(trackRunId, 40);
    const { itemId } = annotate(episodeId, 12, 18);
    expect(annotationOf(temp.db, itemId)?.wallStartMs).toBeNull();
    expect(fillAnnotationWallStarts(temp.db)).toBe(1);
    expect(annotationOf(temp.db, itemId)?.wallStartMs).toBe(t0 + 12_000);
    expect(fillAnnotationWallStarts(temp.db)).toBe(0);
  });

  it("reads a track's wall time by its index, not every chunk", () => {
    // Eight hours of 2 s chunks.
    const run = seedTrackRun(temp.db);
    chunks(run, 8 * 3_600);
    const started = performance.now();
    for (let i = 0; i < 2_000; i++) wallAtSample(temp.db, run, at((i * 13) % 28_800));
    const perCallMs = (performance.now() - started) / 2_000;
    expect(wallAtSample(temp.db, run, at(100))).toBe(t0 + 100_000);
    // A wide bound (a slow runner); a scan of every chunk took about 0.6 ms here.
    expect(perCallMs).toBeLessThan(5);
  });

  it("keeps an annotation when a media episode of another tab is deleted, whenever its next moment comes", () => {
    // A Zoom call annotated 2–4 s, then a video in Safari 5–10 s, its own episode on its own
    // track; « Rien » for that site deletes that episode (`dropRecordingsKeepingNothing`).
    for (const momentFirst of [true, false]) {
      const call = seedEpisode(temp.db, [[0, 40]]);
      chunks(call.trackRunId, 40);
      const { itemId } = annotate(call.episodeId, 2, 4);
      temp.db
        .statement("UPDATE context_annotations SET record = ?, wall_start_ms = ? WHERE item_id = ?")
        .run('{"name":"annotation-001-r01.json"}', t0 + 2_000, itemId);
      const media = seedEpisode(temp.db, [[5, 10]]);
      chunks(media.trackRunId, 12);
      const grow = (endS: number, revision: number) =>
        growAnnotation(temp.db, {
          itemId,
          endUs: us(endS),
          manifest: "{}",
          record: `{"name":"annotation-001-r0${revision}.json"}`,
          files: [],
        });
      if (momentFirst) expect(grow(11, 2)).toBe("grown");
      expect(
        deleteEpisode(temp.db, media.episodeId, { origin: "app", nowMs: t0 + 20_000 }).deleted,
      ).toBe(true);
      if (!momentFirst) expect(grow(15, 2)).toBe("grown");
      expect(
        annotationOf(temp.db, itemId),
        momentFirst ? "moment at 11 s" : "moment at 15 s",
      ).not.toBeNull();
    }
  });

  it("reads a record's revision", () => {
    expect(recordRevision('{"name":"annotation-001-r07.json"}')).toBe(7);
    expect(recordRevision('{"name":"annotation-001.json"}')).toBe(0);
    expect(recordRevision("not json")).toBe(0);
  });

  it("keeps a call's film 7 days after its last moment", () => {
    const createdAtMs = 1_000_000;
    // An annotation of one moment: 7 days after it was made.
    expect(annotationFilmUpAtMs({ createdAtMs, startUs: 0, endUs: 0 })).toBe(
      createdAtMs + ANNOTATION_FILM_MS,
    );
    // A call's, whose last moment ended an hour after its first began.
    expect(annotationFilmUpAtMs({ createdAtMs, startUs: 5_000_000, endUs: 3_605_000_000 })).toBe(
      createdAtMs + 3_600_000 + ANNOTATION_FILM_MS,
    );
  });
});
