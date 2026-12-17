import { transaction, type Database } from "./database";
import { int, intOrNull, str } from "./rows";
import type { SegmentInput } from "./publish";
import { unpackWords, type WordTiming } from "./words";
import { contextEpisodeOf, forgetContextItems } from "./context-items";
import { intersectsDeletedRange } from "./deleted-ranges";
import type { AnnotationFileRole } from "./schema/enums";

// An annotation of a call (ADR 065): a context item of kind `annotation`
// (context-items.ts) with its Hex manifest, its record and its files. Its
// files are context files (`<data>/context/<sha256>`), collected when no item
// and no annotation names them. The film is kept 7 days, longer when the
// user kept the conversation's audio; a private zone that takes the audio
// takes it too. Keyframes, the sheet and the strokes stay with the item.

/** How long an annotation's film is kept (Hex's 7 days, ADR 065). */
export const ANNOTATION_FILM_DAYS = 7;
export const ANNOTATION_FILM_MS = ANNOTATION_FILM_DAYS * 24 * 60 * 60 * 1_000;

export interface AnnotationFile {
  /** As the manifest names it: `../piece-001.mp4`, `frames/frame-01.jpg`, `contact-sheet.jpg`. */
  readonly name: string;
  readonly role: AnnotationFileRole;
  readonly sha256: string;
  readonly bytes: number;
  readonly mediaType: string;
}

export interface NewAnnotation {
  readonly startUs: number;
  readonly endUs: number;
  /** Hex's `annotation.json`, as written. */
  readonly manifest: string;
  /** The helper's `annotation-NNN.json`, to make the keyframes again. */
  readonly record: string;
  readonly files: readonly AnnotationFile[];
  /** When it began in wall time, on the call's microphone track (`wall_start_ms`). */
  readonly wallStartMs?: number | null;
}

export interface AnnotationRow {
  readonly itemId: number;
  readonly startUs: number;
  readonly endUs: number;
  readonly manifest: string;
  readonly record: string;
  readonly filmExpiredAtMs: number | null;
  /** When the user removed its card (✕): hidden, kept while ⌘Z can show it again. */
  readonly removedAtMs: number | null;
  /** When it began in wall time, kept from its first adoption; null for one made before. */
  readonly wallStartMs: number | null;
  readonly files: readonly AnnotationFile[];
}

/** Writes an annotation's rows for item `itemId`, in the caller's transaction. */
export function insertAnnotation(db: Database, itemId: number, annotation: NewAnnotation): void {
  db.statement(
    `INSERT INTO context_annotations (item_id, start_us, end_us, manifest, record, film_expired_at_ms,
       wall_start_ms) VALUES (?, ?, ?, ?, ?, NULL, ?)`,
  ).run(
    itemId,
    annotation.startUs,
    annotation.endUs,
    annotation.manifest,
    annotation.record,
    annotation.wallStartMs ?? null,
  );
  insertFiles(db, itemId, annotation.files);
}

function insertFiles(db: Database, itemId: number, files: readonly AnnotationFile[]): void {
  const insert = db.statement(
    `INSERT INTO context_annotation_files (item_id, name, role, sha256, bytes, media_type)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  for (const file of files) {
    insert.run(itemId, file.name, file.role, file.sha256, file.bytes, file.mediaType);
  }
}

function filesOf(db: Database, itemId: number): AnnotationFile[] {
  return db
    .statement(
      `SELECT name, role, sha256, bytes, media_type FROM context_annotation_files
       WHERE item_id = ? ORDER BY role, name`,
    )
    .all(itemId)
    .map((row) => ({
      name: str(row, "name"),
      role: str(row, "role") as AnnotationFileRole,
      sha256: str(row, "sha256"),
      bytes: int(row, "bytes"),
      mediaType: str(row, "media_type"),
    }));
}

/** One annotation, by its item; null when there is none. */
export function annotationOf(db: Database, itemId: number): AnnotationRow | null {
  const row = db
    .statement(
      `SELECT item_id, start_us, end_us, manifest, record, film_expired_at_ms, removed_at_ms,
         wall_start_ms FROM context_annotations WHERE item_id = ?`,
    )
    .get(itemId);
  if (row === undefined) return null;
  return {
    itemId: int(row, "item_id"),
    startUs: int(row, "start_us"),
    endUs: int(row, "end_us"),
    manifest: str(row, "manifest"),
    record: str(row, "record"),
    filmExpiredAtMs: intOrNull(row, "film_expired_at_ms"),
    removedAtMs: intOrNull(row, "removed_at_ms"),
    wallStartMs: intOrNull(row, "wall_start_ms"),
    files: filesOf(db, itemId),
  };
}

/** An annotation's file by the name its manifest gives it; null when gone (an expired film). */
export function annotationFile(db: Database, itemId: number, name: string): AnnotationFile | null {
  return filesOf(db, itemId).find((file) => file.name === name) ?? null;
}

/**
 * New keyframes and a new sheet for an annotation, once the final transcript
 * made them again: the manifest is replaced, the old frames and sheet rows go
 * (their files are collected), the film stays. False when the item went.
 */
export function replaceAnnotationKeyframes(
  db: Database,
  input: {
    readonly itemId: number;
    readonly manifest: string;
    readonly files: readonly AnnotationFile[];
    /** The record they were made from: when the card grew since, nothing changes. */
    readonly record?: string;
  },
): boolean {
  return transaction(db, () => {
    const changed =
      input.record === undefined
        ? db
            .statement("UPDATE context_annotations SET manifest = ? WHERE item_id = ?")
            .run(input.manifest, input.itemId).changes
        : db
            .statement(
              "UPDATE context_annotations SET manifest = ? WHERE item_id = ? AND record = ?",
            )
            .run(input.manifest, input.itemId, input.record).changes;
    if (changed === 0) return false;
    db.statement(
      "DELETE FROM context_annotation_files WHERE item_id = ? AND role IN ('frame', 'sheet')",
    ).run(input.itemId);
    insertFiles(
      db,
      input.itemId,
      input.files.filter((file) => file.role !== "film"),
    );
    return true;
  });
}

/**
 * The revision a helper's record names (`annotation-001-r07.json` → 7); 0
 * for a record of one annotation alone (`annotation-001.json`).
 */
export function recordRevision(record: string): number {
  let name: unknown;
  try {
    const parsed: unknown = JSON.parse(record);
    name = typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "name") : null;
  } catch {
    return 0;
  }
  const match = typeof name === "string" ? /-r(\d+)\.json$/u.exec(name) : null;
  return match === null ? 0 : Number(match[1]);
}

/**
 * A call's one annotation grows by a moment (ADR 065): its end, manifest and
 * record are the helper's latest revision; its keyframes and sheet are
 * replaced; its film gains the pieces it did not hold yet, unless its film
 * already went (7 days, or a private zone): then no piece comes back. `gone`
 * when the item is gone (removed by the user): it does not come back;
 * `stale` when the card holds this revision or a later one already.
 */
export function growAnnotation(
  db: Database,
  input: {
    readonly itemId: number;
    readonly endUs: number;
    readonly manifest: string;
    readonly record: string;
    readonly files: readonly AnnotationFile[];
  },
): "grown" | "gone" | "stale" | "forgotten" {
  return transaction(db, () => {
    const item = db
      .statement("SELECT track_run_id, span_start, span_end FROM context_items WHERE id = ?")
      .get(input.itemId);
    if (item === undefined) return "gone";
    const current = annotationOf(db, input.itemId);
    if (current === null) return "gone";
    // Checked as it is written: a revision finished late never overwrites a later one.
    if (recordRevision(input.record) <= recordRevision(current.record)) return "stale";
    // A stretch of it forgotten meanwhile (« Effacer les N dernières minutes » during a moment's
    // last seconds): the whole annotation is forgotten, its film with it, never grown into it.
    if (annotationWallForgotten(db, current, input.endUs, contextEpisodeOf(db, input.itemId))) {
      forgetContextItems(db, [input.itemId]);
      return "forgotten";
    }
    db.statement(
      `UPDATE context_annotations SET end_us = max(end_us, ?), manifest = ?, record = ?
       WHERE item_id = ?`,
    ).run(input.endUs, input.manifest, input.record, input.itemId);
    db.statement(
      "DELETE FROM context_annotation_files WHERE item_id = ? AND role IN ('frame', 'sheet')",
    ).run(input.itemId);
    const held = new Set(current.files.map((file) => file.name));
    const filmGone = current.filmExpiredAtMs !== null;
    insertFiles(
      db,
      input.itemId,
      input.files.filter((file) => file.role !== "film" || (!filmGone && !held.has(file.name))),
    );
    const spanStart = intOrNull(item, "span_start");
    const spanEnd = intOrNull(item, "span_end");
    const end = sampleAtContinuous(db, int(item, "track_run_id"), input.endUs);
    if (spanStart !== null && spanEnd !== null && end !== null && end > spanEnd) {
      db.statement(
        "UPDATE context_items SET span_end = ?, updated_at_ms = updated_at_ms WHERE id = ?",
      ).run(end, input.itemId);
    }
    return "grown";
  });
}

/**
 * The card of a call's annotation (ADR 065), found again after core
 * restarted or its conversation regrouped: the annotation starting at
 * `startUs` on the continuous clock (every revision of a call's annotation
 * starts there), the call's episode's first. Two annotations starting at the
 * same microsecond after two starts of the Mac are negligible: the start alone
 * is the key (the eighth review). Null when none.
 */
export function callAnnotationOf(db: Database, episodeId: number, startUs: number): number | null {
  const ids = db
    .statement("SELECT item_id FROM context_annotations WHERE start_us = ? ORDER BY item_id")
    .all(startUs)
    .map((row) => int(row, "item_id"));
  return ids.find((itemId) => contextEpisodeOf(db, itemId) === episodeId) ?? ids[0] ?? null;
}

/** The wall time at a time on a track run's continuous clock, from its nearest chunk; null without one. */
export function wallAtContinuous(
  db: Database,
  trackRunId: number,
  continuousUs: number,
): number | null {
  const near = db
    .statement(
      `SELECT continuous_us, wall_ms FROM chunks
       WHERE track_run_id = ? AND continuous_us IS NOT NULL
       ORDER BY abs(continuous_us - ?) LIMIT 1`,
    )
    .get(trackRunId, continuousUs);
  if (near === undefined) return null;
  return int(near, "wall_ms") + Math.round((continuousUs - int(near, "continuous_us")) / 1_000);
}

/** The wall time at a sample of a track run, from the chunk holding it (else its first); null without one. */
export function wallAtSample(db: Database, trackRunId: number, sample: number): number | null {
  const near =
    db
      .statement(
        // By the run's sample index: the chunk holding it, else the first (the ninth review: a
        // scan of every chunk took about 1 ms a call over 8 h).
        `SELECT c.sample_start, c.wall_ms, t.sample_rate FROM chunks c
       JOIN track_runs t ON t.id = c.track_run_id
       WHERE c.track_run_id = ? AND c.sample_start <= ? ORDER BY c.sample_start DESC LIMIT 1`,
      )
      .get(trackRunId, sample) ??
    db
      .statement(
        `SELECT c.sample_start, c.wall_ms, t.sample_rate FROM chunks c
         JOIN track_runs t ON t.id = c.track_run_id
         WHERE c.track_run_id = ? ORDER BY c.sample_start LIMIT 1`,
      )
      .get(trackRunId);
  if (near === undefined) return null;
  return (
    int(near, "wall_ms") +
    Math.round(((sample - int(near, "sample_start")) * 1_000) / int(near, "sample_rate"))
  );
}

/**
 * The call's microphone track for an annotation (ADR 065): among the
 * episode's input tracks whose continuous clock holds `startUs`, the one
 * whose wall time there is nearest `aroundWallMs` (now, while the call runs;
 * its folder's time for one adopted later). An episode merged across a
 * restart of the Mac has two tracks whose clocks both hold that value: the
 * wall time tells them apart. Null when none holds it.
 */
export function callTrackRunOf(
  db: Database,
  episodeId: number,
  startUs: number,
  aroundWallMs: number,
): number | null {
  const runs = db
    .statement(
      `SELECT DISTINCT r.track_run_id FROM episode_regions m
       JOIN speech_regions r ON r.id = m.speech_region_id
       JOIN track_runs t ON t.id = r.track_run_id
       WHERE m.episode_id = ? AND t.source_kind = 'input' AND t.derived_from_run_id IS NULL`,
    )
    .all(episodeId)
    .map((row) => int(row, "track_run_id"));
  // A track whose chunks hold the start first (after a microphone change the old track ended
  // before it, the new one holds it); one that may still be recording it, 10 min past its last
  // chunk, only when none does (the ninth review).
  let best: { run: number; holds: boolean; distance: number } | null = null;
  for (const run of runs) {
    // Its first chunk's start and its last chunk's real end, by the sample index.
    const head = db
      .statement(
        `SELECT continuous_us FROM chunks WHERE track_run_id = ? AND continuous_us IS NOT NULL
         ORDER BY sample_start LIMIT 1`,
      )
      .get(run);
    const tail = db
      .statement(
        `SELECT c.continuous_us + (c.sample_count * 1000000) / t.sample_rate AS reach FROM chunks c
         JOIN track_runs t ON t.id = c.track_run_id
         WHERE c.track_run_id = ? AND c.continuous_us IS NOT NULL
         ORDER BY c.sample_start DESC LIMIT 1`,
      )
      .get(run);
    const first = head === undefined ? null : intOrNull(head, "continuous_us");
    const last = tail === undefined ? null : intOrNull(tail, "reach");
    // Its clock holds the start (a margin past its last chunk: a moment as it is recorded).
    if (
      first === null ||
      last === null ||
      startUs < first - 60_000_000 ||
      startUs > last + 600_000_000
    )
      continue;
    const wall = wallAtContinuous(db, run, startUs);
    if (wall === null) continue;
    const holds = startUs >= first && startUs < last;
    const distance = Math.abs(wall - aroundWallMs);
    if (
      best === null ||
      (holds && !best.holds) ||
      (holds === best.holds && distance < best.distance)
    ) {
      best = { run, holds, distance };
    }
  }
  return best?.run ?? null;
}

/**
 * Whether a stretch of an annotation was forgotten (minutes erased, a passage
 * deleted), from its start to `endUs` (its end, or a new end as it grows):
 * a tombstone of every track (`all`), or one of a Mac track of its call's
 * conversation (`episodeId`), never of another track (a site's audio a
 * privacy rule took in another tab) nor of a phone recording (ADR 032).
 * Compared in wall time from its start kept at adoption; for one whose wall
 * start could not be read, on each of its conversation's Mac tracks.
 */
export function annotationWallForgotten(
  db: Database,
  row: { readonly startUs: number; readonly wallStartMs: number | null },
  endUs: number,
  episodeId: number | null,
): boolean {
  const runs =
    episodeId === null
      ? []
      : db
          .statement(
            `SELECT DISTINCT r.track_run_id FROM episode_regions m
             JOIN speech_regions r ON r.id = m.speech_region_id
             JOIN track_runs t ON t.id = r.track_run_id
             WHERE m.episode_id = ? AND t.source_kind <> 'phone'`,
          )
          .all(episodeId)
          .map((entry) => int(entry, "track_run_id"));
  if (row.wallStartMs === null) {
    return runs.some((run) => {
      const wallStartMs = wallAtContinuous(db, run, row.startUs);
      const wallEndMs = wallAtContinuous(db, run, endUs);
      return (
        wallStartMs !== null &&
        wallEndMs !== null &&
        intersectsDeletedRange(db, {
          trackRunId: run,
          sampleStart: sampleAtContinuous(db, run, row.startUs),
          sampleEnd: sampleAtContinuous(db, run, endUs),
          wallStartMs,
          wallEndMs,
        })
      );
    });
  }
  const startMs = row.wallStartMs;
  const endMs = startMs + Math.max(1, Math.round((endUs - row.startUs) / 1_000));
  return db
    .statement(
      "SELECT scope, track_run_id FROM deleted_ranges WHERE wall_start_ms < ? AND wall_end_ms > ?",
    )
    .all(endMs, startMs)
    .some(
      (tombstone) =>
        str(tombstone, "scope") === "all" ||
        runs.includes(intOrNull(tombstone, "track_run_id") ?? -1),
    );
}

/**
 * Annotations made before their wall start was kept: read once from the
 * call's microphone track of their conversation (`callTrackRunOf`), near when
 * their card was made (its first moment's end), never from the track their
 * item sits on now (unpinned or regrouped, it may be another start's).
 */
export function fillAnnotationWallStarts(db: Database): number {
  const rows = db
    .statement(
      `SELECT a.item_id, a.start_us, i.created_at_ms FROM context_annotations a
       JOIN context_items i ON i.id = a.item_id WHERE a.wall_start_ms IS NULL`,
    )
    .all();
  const update = db.statement("UPDATE context_annotations SET wall_start_ms = ? WHERE item_id = ?");
  let filled = 0;
  for (const row of rows) {
    const itemId = int(row, "item_id");
    const startUs = int(row, "start_us");
    const episodeId = contextEpisodeOf(db, itemId);
    const run =
      episodeId === null ? null : callTrackRunOf(db, episodeId, startUs, int(row, "created_at_ms"));
    const wall = run === null ? null : wallAtContinuous(db, run, startUs);
    if (wall === null) continue;
    update.run(wall, itemId);
    filled += 1;
  }
  return filled;
}

/** The names of an annotation's film pieces it holds, to adopt only the new ones. */
export function annotationFilmNames(db: Database, itemId: number): string[] {
  return filesOf(db, itemId)
    .filter((file) => file.role === "film")
    .map((file) => file.name);
}

/** The items of an episode's annotations whose film is still kept, with their start. */
export function annotationsWithFilm(db: Database): {
  readonly itemId: number;
  readonly createdAtMs: number;
  readonly trackRunId: number;
  readonly anchorSample: number;
  readonly startUs: number;
  readonly endUs: number;
}[] {
  return db
    .statement(
      `SELECT a.item_id, i.created_at_ms, i.track_run_id, i.anchor_sample, a.start_us, a.end_us
       FROM context_annotations a JOIN context_items i ON i.id = a.item_id
       WHERE a.film_expired_at_ms IS NULL`,
    )
    .all()
    .map((row) => ({
      itemId: int(row, "item_id"),
      createdAtMs: int(row, "created_at_ms"),
      trackRunId: int(row, "track_run_id"),
      anchorSample: int(row, "anchor_sample"),
      startUs: int(row, "start_us"),
      endUs: int(row, "end_us"),
    }));
}

/**
 * When an annotation's film is up (ADR 065): 7 days after its last moment.
 * A call's annotation is one film the panel plays whole: it goes whole, its
 * clock started by its last moment, so its last moments get their 7 days
 * too (its first ones keep theirs, plus the call's length). The card was made
 * at the first moment's end, `createdAtMs`; the last moment ended the span
 * between its start and its end later.
 */
export function annotationFilmUpAtMs(row: {
  readonly createdAtMs: number;
  readonly startUs: number;
  readonly endUs: number;
}): number {
  return (
    row.createdAtMs +
    Math.max(0, Math.round((row.endUs - row.startUs) / 1_000)) +
    ANNOTATION_FILM_MS
  );
}

/** The film of an annotation goes: its rows (the files are collected); the rest stays. */
export function expireAnnotationFilm(db: Database, itemId: number, nowMs: number): boolean {
  return transaction(db, () => {
    const changed = db
      .statement(
        "UPDATE context_annotations SET film_expired_at_ms = ? WHERE item_id = ? AND film_expired_at_ms IS NULL",
      )
      .run(nowMs, itemId).changes;
    if (changed === 0) return false;
    db.statement("DELETE FROM context_annotation_files WHERE item_id = ? AND role = 'film'").run(
      itemId,
    );
    return true;
  });
}

/** The sample of a track run at a time on the continuous clock, from its nearest chunk; null without one. */
export function sampleAtContinuous(
  db: Database,
  trackRunId: number,
  continuousUs: number,
): number | null {
  const near =
    db
      .statement(
        `SELECT c.sample_start, c.continuous_us, t.sample_rate FROM chunks c
         JOIN track_runs t ON t.id = c.track_run_id
         WHERE c.track_run_id = ? AND c.continuous_us IS NOT NULL AND c.continuous_us <= ?
         ORDER BY c.continuous_us DESC LIMIT 1`,
      )
      .get(trackRunId, continuousUs) ??
    db
      .statement(
        `SELECT c.sample_start, c.continuous_us, t.sample_rate FROM chunks c
         JOIN track_runs t ON t.id = c.track_run_id
         WHERE c.track_run_id = ? AND c.continuous_us IS NOT NULL
         ORDER BY c.continuous_us ASC LIMIT 1`,
      )
      .get(trackRunId);
  if (near === undefined) return null;
  const sample =
    int(near, "sample_start") +
    Math.round(
      ((continuousUs - int(near, "continuous_us")) * int(near, "sample_rate")) / 1_000_000,
    );
  return Math.max(sample, 0);
}

/**
 * Where an annotation goes (ADR 065): pinned to the stretch it was filmed
 * over, on the episode's microphone track, its anchor inside a member slice
 * of the episode and outside every deletion. Null when the episode holds no
 * microphone audio there (the add is then refused, its files collected).
 */
export function planAnnotationAnchor(
  db: Database,
  input: {
    readonly episodeId: number;
    readonly startUs: number;
    readonly endUs: number;
    /** The call's microphone track (`callTrackRunOf`): the only one taken when given. */
    readonly trackRunId?: number;
  },
): {
  readonly episodeId: number;
  readonly trackRunId: number;
  readonly anchorSample: number;
  readonly span: { readonly start: number; readonly end: number };
} | null {
  const slices = db
    .statement(
      `SELECT r.track_run_id, m.slice_sample_start AS start,
         coalesce(m.slice_sample_end, r.sample_end, ${Number.MAX_SAFE_INTEGER}) AS end
       FROM episode_regions m
       JOIN speech_regions r ON r.id = m.speech_region_id
       JOIN track_runs t ON t.id = r.track_run_id
       WHERE m.episode_id = ? AND t.source_kind = 'input' AND t.derived_from_run_id IS NULL
       ORDER BY r.track_run_id, m.slice_sample_start`,
    )
    .all(input.episodeId)
    .map((row) => ({
      run: int(row, "track_run_id"),
      start: int(row, "start"),
      end: int(row, "end"),
    }));
  const { startUs, endUs } = input;
  let best: { run: number; anchor: number; start: number; end: number; distance: number } | null =
    null;
  for (const run of new Set(slices.map((slice) => slice.run))) {
    if (input.trackRunId !== undefined && run !== input.trackRunId) continue;
    const start = sampleAtContinuous(db, run, startUs);
    const end = sampleAtContinuous(db, run, endUs);
    if (start === null || end === null) continue;
    const spanEnd = Math.max(end, start + 1);
    for (const slice of slices.filter((s) => s.run === run)) {
      // The slice the stretch overlaps, else the nearest: an annotation may start in a silence.
      const anchor = Math.min(Math.max(start, slice.start), slice.end - 1);
      const distance = anchor - start === 0 ? 0 : Math.abs(anchor - start);
      if (best === null || distance < best.distance)
        best = { run, anchor, start, end: spanEnd, distance };
    }
  }
  if (best === null) return null;
  const covered = db
    .statement(
      `SELECT 1 AS hit FROM deleted_ranges WHERE scope = 'track_run' AND track_run_id = ?
         AND sample_start <= ? AND sample_end > ? LIMIT 1`,
    )
    .get(best.run, best.anchor, best.anchor);
  if (covered !== undefined) return null;
  return {
    episodeId: input.episodeId,
    trackRunId: best.run,
    anchorSample: best.anchor,
    span: { start: Math.min(best.start, best.anchor), end: Math.max(best.end, best.anchor + 1) },
  };
}

/** A time on the continuous clock (µs) at a sample of a track run, from its nearest chunk; null without one. */
export function continuousAtSample(
  db: Database,
  trackRunId: number,
  sample: number,
): number | null {
  const near =
    db
      .statement(
        `SELECT c.sample_start, c.continuous_us, t.sample_rate FROM chunks c
         JOIN track_runs t ON t.id = c.track_run_id
         WHERE c.track_run_id = ? AND c.continuous_us IS NOT NULL AND c.sample_start <= ?
         ORDER BY c.sample_start DESC LIMIT 1`,
      )
      .get(trackRunId, sample) ??
    db
      .statement(
        `SELECT c.sample_start, c.continuous_us, t.sample_rate FROM chunks c
         JOIN track_runs t ON t.id = c.track_run_id
         WHERE c.track_run_id = ? AND c.continuous_us IS NOT NULL
         ORDER BY c.sample_start ASC LIMIT 1`,
      )
      .get(trackRunId);
  if (near === undefined) return null;
  return (
    int(near, "continuous_us") +
    Math.round(((sample - int(near, "sample_start")) * 1_000_000) / int(near, "sample_rate"))
  );
}

export interface AnnotationTimed {
  readonly t0: number;
  readonly t1: number;
  readonly text: string;
}

/** A segment as `annotationWords` reads it: its samples, its text, and the engine's words. */
interface SpokenSegment {
  readonly trackRunId: number;
  readonly sampleStart: number;
  readonly sampleEnd: number;
  readonly text: string;
  /** What the word offsets index: the engine's text (a correction keeps its times). */
  readonly spoken: string;
  readonly words: readonly WordTiming[] | null;
}

/**
 * What was said over an annotation (ADR 065), from the episode's transcript on
 * every track: the final one when there is one, else the near-live one, else
 * `live`, what the live model read for the annotation and kept in memory.
 * Times are milliseconds from `fromUs`. A segment without word times gives no
 * words and marks the whole as `estimated`: its cue words then take its time.
 */
export function annotationWords(
  db: Database,
  input: {
    readonly episodeId: number;
    readonly fromUs: number;
    readonly toUs: number;
    readonly live?: readonly SegmentInput[];
    /** The call's microphone track (`callTrackRunOf`): other tracks are read through wall time. */
    readonly callTrackRunId?: number;
  },
): {
  readonly segments: AnnotationTimed[];
  readonly words: AnnotationTimed[];
  readonly estimated: boolean;
} {
  const run =
    db
      .statement(
        `SELECT run_id FROM episode_analysis WHERE episode_id = ? AND stage IN ('asr', 'asr_live')
         ORDER BY CASE stage WHEN 'asr' THEN 0 ELSE 1 END LIMIT 1`,
      )
      .get(input.episodeId) ?? null;
  const stored: SpokenSegment[] =
    run === null
      ? []
      : db
          .statement(
            `SELECT track_run_id, sample_start, sample_end, text, original_text, words
             FROM segments WHERE run_id = ? ORDER BY seq`,
          )
          .all(int(run, "run_id"))
          .map((row) => {
            const blob = row["words"];
            const text = str(row, "text");
            return {
              trackRunId: int(row, "track_run_id"),
              sampleStart: int(row, "sample_start"),
              sampleEnd: int(row, "sample_end"),
              text,
              spoken: typeof row["original_text"] === "string" ? str(row, "original_text") : text,
              words: blob instanceof Uint8Array ? unpackWords(blob) : null,
            };
          });
  const said = wordsOf(db, stored, input);
  if (said.segments.length > 0 || input.live === undefined) return said;
  return wordsOf(
    db,
    input.live.map((segment) => ({
      trackRunId: segment.trackRunId,
      sampleStart: segment.sampleStart,
      sampleEnd: segment.sampleEnd,
      text: segment.text,
      spoken: segment.text,
      words: segment.words ?? null,
    })),
    input,
  );
}

/**
 * Whole words of a segment's text, timed by the timings over them. A model's
 * timings may be pieces of words (Parakeet's tokens: « Reg », « ar », « de »):
 * a word takes the first start and the last end of those it holds. Times are
 * ms from the segment's start, as the timings'.
 */
export function wholeWords(
  text: string,
  timings: readonly WordTiming[],
): { readonly text: string; readonly startMs: number; readonly endMs: number }[] {
  const words: { text: string; startMs: number; endMs: number }[] = [];
  for (const match of text.matchAll(/\S+/gu)) {
    const start = match.index;
    const end = start + match[0].length;
    const over = timings.filter((timing) => timing.charStart < end && timing.charEnd > start);
    if (over.length === 0) continue;
    words.push({
      text: match[0],
      startMs: Math.min(...over.map((timing) => timing.startMs)),
      endMs: Math.max(...over.map((timing) => timing.endMs)),
    });
  }
  return words;
}

function wordsOf(
  db: Database,
  spoken: readonly SpokenSegment[],
  input: { readonly fromUs: number; readonly toUs: number; readonly callTrackRunId?: number },
): {
  readonly segments: AnnotationTimed[];
  readonly words: AnnotationTimed[];
  readonly estimated: boolean;
} {
  const ms = (us: number) => Math.max(0, Math.round((us - input.fromUs) / 1_000));
  const segments: AnnotationTimed[] = [];
  const words: AnnotationTimed[] = [];
  let estimated = false;
  // With the call's track known, every track's time comes to the call's clock through wall
  // time: a track of another start of the Mac, its continuous clock holding the same values,
  // falls far outside (the eighth review).
  const callRun = input.callTrackRunId;
  const wallFrom = callRun === undefined ? null : wallAtContinuous(db, callRun, input.fromUs);
  const onCallClock = (run: number, sample: number): number | null => {
    if (callRun === undefined) return continuousAtSample(db, run, sample);
    const wall = wallAtSample(db, run, sample);
    return wall === null || wallFrom === null ? null : input.fromUs + (wall - wallFrom) * 1_000;
  };
  for (const segment of spoken) {
    const startUs = onCallClock(segment.trackRunId, segment.sampleStart);
    const endUs = onCallClock(segment.trackRunId, segment.sampleEnd);
    if (startUs === null || endUs === null || endUs < input.fromUs || startUs > input.toUs)
      continue;
    segments.push({ t0: ms(startUs), t1: ms(endUs), text: segment.text });
    if (segment.words === null) {
      estimated = true;
      continue;
    }
    for (const word of wholeWords(segment.spoken, segment.words)) {
      words.push({
        t0: ms(startUs + word.startMs * 1_000),
        t1: ms(startUs + word.endMs * 1_000),
        text: word.text,
      });
    }
  }
  segments.sort((a, b) => a.t0 - b.t0);
  words.sort((a, b) => a.t0 - b.t0);
  return { segments, words, estimated };
}

/** A word heard this close to the far side's speech is taken for it: its echo lags a little. */
const FAR_MARGIN_US = 300_000;

/**
 * The words the live model read on an episode's microphone (its input track,
 * not a copy derived from it), on the continuous clock: what the helper looks
 * for a pointing phrase in (ADR 065). Words without times take their
 * segment's span, spread evenly. Only words ending after `afterUs`.
 *
 * The far side's voice: without headphones the microphone hears it too, and
 * its microphone without the far voice (ADR 055) is made only once the call
 * closed. So a word said while the episode's far side speaks (its app or
 * system track's speech, the open region included) is left out: a phrase the
 * user says over the other is rare, one heard from the speakers is not.
 */
export function heardWords(
  db: Database,
  episodeId: number,
  segments: readonly SegmentInput[],
  afterUs: number,
): { readonly startUs: number; readonly endUs: number; readonly text: string }[] {
  const far = db
    .statement(
      `SELECT r.track_run_id, m.slice_sample_start AS start,
         coalesce(m.slice_sample_end, r.sample_end) AS end
       FROM episode_regions m
       JOIN speech_regions r ON r.id = m.speech_region_id
       JOIN track_runs t ON t.id = r.track_run_id
       WHERE m.episode_id = ? AND t.source_kind <> 'input'`,
    )
    .all(episodeId)
    .flatMap((row) => {
      const run = int(row, "track_run_id");
      const startUs = continuousAtSample(db, run, int(row, "start"));
      const end = intOrNull(row, "end");
      const endUs = end === null ? Number.MAX_SAFE_INTEGER : continuousAtSample(db, run, end);
      return startUs === null || endUs === null ? [] : [{ startUs, endUs }];
    });
  const overFar = (startUs: number, endUs: number) =>
    far.some(
      (span) => startUs < span.endUs + FAR_MARGIN_US && endUs > span.startUs - FAR_MARGIN_US,
    );
  const microphone = new Map<number, boolean>();
  const isMicrophone = (trackRunId: number) => {
    const known = microphone.get(trackRunId);
    if (known !== undefined) return known;
    const row = db
      .statement("SELECT source_kind, derived_from_run_id FROM track_runs WHERE id = ?")
      .get(trackRunId);
    const yes =
      row !== undefined && row["source_kind"] === "input" && row["derived_from_run_id"] === null;
    microphone.set(trackRunId, yes);
    return yes;
  };
  const heard: { startUs: number; endUs: number; text: string }[] = [];
  for (const segment of segments) {
    if (!isMicrophone(segment.trackRunId)) continue;
    const startUs = continuousAtSample(db, segment.trackRunId, segment.sampleStart);
    const endUs = continuousAtSample(db, segment.trackRunId, segment.sampleEnd);
    if (startUs === null || endUs === null || endUs <= afterUs) continue;
    const timings = segment.words ?? [];
    if (timings.length > 0) {
      // Parakeet times pieces of words: the phrase is found in whole ones.
      for (const word of wholeWords(segment.text, timings)) {
        const wordEnd = startUs + word.endMs * 1_000;
        if (wordEnd <= afterUs) continue;
        heard.push({ startUs: startUs + word.startMs * 1_000, endUs: wordEnd, text: word.text });
      }
      continue;
    }
    const texts = segment.text.split(/\s+/u).filter((text) => text.length > 0);
    const step = (endUs - startUs) / Math.max(texts.length, 1);
    for (const [index, text] of texts.entries()) {
      const wordEnd = Math.round(startUs + step * (index + 1));
      if (wordEnd <= afterUs) continue;
      heard.push({ startUs: Math.round(startUs + step * index), endUs: wordEnd, text });
    }
  }
  return heard
    .filter((word) => !overFar(word.startUs, word.endUs))
    .toSorted((a, b) => a.startUs - b.startUs);
}

const ENABLED_KEY = "annotate.enabled";

/** Whether the user turned annotating calls on (off by default, ADR 065). */
export function annotationEnabled(db: Database): boolean {
  const row = db.statement("SELECT value FROM settings WHERE key = ?").get(ENABLED_KEY);
  return row !== undefined && JSON.parse(str(row, "value")) === true;
}

export function setAnnotationEnabled(db: Database, enabled: boolean, nowMs: number): void {
  db.statement(
    `INSERT INTO settings (key, value, updated_at_ms) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at_ms = excluded.updated_at_ms`,
  ).run(ENABLED_KEY, JSON.stringify(enabled), nowMs);
}

const DRAW_KEY = "annotate.drawKey";
const FORGOTTEN_CALLS = "annotate.forgottenCalls";
/** How many forgotten call annotations are remembered: far more than calls in a week. */
const FORGOTTEN_CALLS_KEPT = 200;

function forgottenCalls(db: Database): number[] {
  const row = db.statement("SELECT value FROM settings WHERE key = ?").get(FORGOTTEN_CALLS);
  if (row === undefined) return [];
  const value: unknown = JSON.parse(str(row, "value"));
  return Array.isArray(value)
    ? value.flatMap((entry: unknown) => {
        if (typeof entry !== "object" || entry === null) return [];
        const startUs = Reflect.get(entry, "startUs");
        return typeof startUs === "number" ? [startUs] : [];
      })
    : [];
}

type ForgottenListener = (startUs: number) => void;
const forgottenListeners = new Set<ForgottenListener>();

/**
 * Told each call annotation forgotten, by its start (core removes its film from
 * the helper's folder at once, ADR 065). Returns how to stop being told.
 */
export function onCallAnnotationForgotten(listener: ForgottenListener): () => void {
  forgottenListeners.add(listener);
  return () => forgottenListeners.delete(listener);
}

/**
 * A call's annotation forgotten (ADR 065): its stretch erased (« Effacer les
 * N dernières minutes », a passage or a conversation deleted, a stretch of it
 * forgotten as it grew), or its removed card past any ⌘Z. Later revisions of
 * that call, which hold every moment's film, never make its card again, nor
 * the sweep: remembered in the settings by the annotation's start on the
 * continuous clock (the helper's own key; one of another start of the Mac
 * beginning at the same microsecond is negligible), whatever became of the
 * conversation; a restart keeps it. Annotations of one capture (no revision)
 * need none. Listeners are told, to remove the film from disk.
 */
export function markCallAnnotationForgotten(db: Database, itemId: number, nowMs: number): void {
  const row = annotationOf(db, itemId);
  if (row === null) return;
  if (recordRevision(row.record) === 0) {
    for (const listener of forgottenListeners) listener(row.startUs);
    return;
  }
  forgetCallAnnotation(db, row.startUs, nowMs);
}

/**
 * A call's annotation forgotten by its start, with or without a card (one
 * whose first revision falls in a stretch already erased).
 */
export function forgetCallAnnotation(db: Database, startUs: number, nowMs: number): void {
  for (const listener of forgottenListeners) listener(startUs);
  const kept = forgottenCalls(db).filter((known) => known !== startUs);
  kept.push(startUs);
  db.statement(
    `INSERT INTO settings (key, value, updated_at_ms) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at_ms = excluded.updated_at_ms`,
  ).run(
    FORGOTTEN_CALLS,
    JSON.stringify(kept.slice(-FORGOTTEN_CALLS_KEPT).map((known) => ({ startUs: known }))),
    nowMs,
  );
}

/** Whether this call's annotation was forgotten (`markCallAnnotationForgotten`). */
export function callAnnotationForgotten(db: Database, startUs: number): boolean {
  return forgottenCalls(db).includes(startUs);
}

/**
 * What ⌘Z holds of a removed card (ADR 065): its item and its start, which no
 * other annotation shares; an item's id alone may come back as another's.
 */
export function annotationKey(itemId: number, startUs: number): string {
  return `${itemId}:${startUs}`;
}

/** Removed cards (✕, hidden) that no ⌘Z holds any more (`held`, by `annotationKey`): to forget for good. */
export function removedAnnotationsOutside(db: Database, held: ReadonlySet<string>): number[] {
  return db
    .statement("SELECT item_id, start_us FROM context_annotations WHERE removed_at_ms IS NOT NULL")
    .all()
    .filter((row) => !held.has(annotationKey(int(row, "item_id"), int(row, "start_us"))))
    .map((row) => int(row, "item_id"));
}

/** The draw key until the user chooses one: ⌃ alone, either side (ADR 065, Téo's choice). */
export const DEFAULT_DRAW_KEY = "control";

/**
 * The key held to draw during a recorded call (ADR 065): « control » unless
 * the user chose another in Raccourcis; null when they took it away.
 */
export function annotationDrawKey(db: Database): string | null {
  const row = db.statement("SELECT value FROM settings WHERE key = ?").get(DRAW_KEY);
  if (row === undefined) return DEFAULT_DRAW_KEY;
  const value: unknown = JSON.parse(str(row, "value"));
  return typeof value === "string" ? value : null;
}

export function setAnnotationDrawKey(db: Database, key: string | null, nowMs: number): void {
  db.statement(
    `INSERT INTO settings (key, value, updated_at_ms) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at_ms = excluded.updated_at_ms`,
  ).run(DRAW_KEY, JSON.stringify(key), nowMs);
}

/** The annotations of an episode (by their item), with their film still kept. */
export function annotationsOfEpisode(db: Database, episodeId: number): number[] {
  return annotationsWithFilm(db)
    .filter((row) => {
      const owner = db
        .statement(
          `SELECT m.episode_id FROM speech_regions r
           JOIN episode_regions m ON m.speech_region_id = r.id
           WHERE r.track_run_id = ? AND r.sample_start <= ? AND m.slice_sample_start <= ?
             AND coalesce(m.slice_sample_end, r.sample_end, ${Number.MAX_SAFE_INTEGER}) > ?
           ORDER BY m.episode_id DESC LIMIT 1`,
        )
        .get(row.trackRunId, row.anchorSample, row.anchorSample, row.anchorSample);
      return owner !== undefined && int(owner, "episode_id") === episodeId;
    })
    .map((row) => row.itemId);
}
