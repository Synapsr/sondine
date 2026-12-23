import { transaction, type Database } from "./database";
import { HELPER_SUFFIXES, MERGED_HELPERS_KEY } from "./merged-apps";
import { dropRecordingsKeepingNothing } from "./privacy-policy";
import { moveAppZones } from "./privacy-zones";
import type { DroppedEpisodes } from "./web-plays";
import { int, intOrNull, str, strOrNull } from "./rows";

// Helper apps that stood for their app (architecture §3, rule 5). Until 0.28,
// a helper process of an app the sandboxed helper could not read, Discord since
// it runs from `~/Library/Application Support/discord` (December 2026), took
// its own bundle id and name: `com.hnc.Discord.helper.Renderer`, « Discord
// Helper (Renderer) ». The resolver now names the app; this merges, once, the
// rows the old one left into their app's, with everything that cites them.

/** A helper app's name: « Discord Helper », « Discord Helper (Renderer) ». */
const HELPER_NAME = /^(.+?) Helper(?: \((?:Renderer|GPU|Plugin|Alerts)\))?$/;

/** `com.hnc.Discord.helper.Renderer` → `com.hnc.Discord`; null for any other id. */
export function helperAppBase(bundleId: string): string | null {
  const lowered = bundleId.toLowerCase();
  const suffix = HELPER_SUFFIXES.filter((candidate) => lowered.endsWith(candidate)).reduce<
    string | null
  >(
    (longest, candidate) =>
      longest === null || candidate.length > longest.length ? candidate : longest,
    null,
  );
  if (suffix === null) return null;
  const base = bundleId.slice(0, -suffix.length);
  return base.includes(".") && !base.startsWith(".") && !base.endsWith(".") ? base : null;
}

export interface HelperMerge {
  readonly from: string;
  readonly to: string;
}

export interface HelperMergeReport {
  /** Each helper row merged, into its app's id. */
  readonly merged: readonly HelperMerge[];
  /** Rows that looked like a helper's but were left alone: no helper name. */
  readonly kept: readonly string[];
  /** Episodes the merged rows cited, left for `dropMergedHelperRecordings`. */
  readonly episodes: number;
  /** Rules the app and its helper both had, and differed on: which one stays is said where it is decided. */
  readonly conflicts: readonly string[];
}

interface AppRow {
  readonly id: number;
  readonly bundleId: string;
  readonly name: string | null;
  readonly firstSeenMs: number;
  readonly lastSeenMs: number;
}

const readApp = (db: Database, bundleId: string): AppRow | null => {
  const row = db
    .statement(
      "SELECT id, bundle_id, name, first_seen_ms, last_seen_ms FROM apps WHERE bundle_id = ?",
    )
    .get(bundleId);
  return row === undefined
    ? null
    : {
        id: int(row, "id"),
        bundleId: str(row, "bundle_id"),
        name: strOrNull(row, "name"),
        firstSeenMs: int(row, "first_seen_ms"),
        lastSeenMs: int(row, "last_seen_ms"),
      };
};

function readSetting(db: Database, key: string): unknown {
  const row = db.statement("SELECT value FROM settings WHERE key = ?").get(key);
  if (row === undefined) return undefined;
  try {
    return JSON.parse(str(row, "value"));
  } catch {
    return undefined;
  }
}

function writeSetting(db: Database, key: string, value: unknown, nowMs: number): void {
  db.statement(
    `INSERT INTO settings (key, value, updated_at_ms) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at_ms = excluded.updated_at_ms`,
  ).run(key, JSON.stringify(value), nowMs);
}

/** A rule set by bundle id (`dictation.apps`, `dictation.text`…): the app's own rule wins. */
function moveKey(db: Database, key: string, from: string, to: string, nowMs: number): boolean {
  const value = readSetting(db, key);
  if (typeof value !== "object" || value === null || Array.isArray(value) || !(from in value)) {
    return false;
  }
  const entries = new Map(Object.entries(value));
  const helper = entries.get(from);
  entries.delete(from);
  const conflict = entries.has(to) && entries.get(to) !== helper;
  if (!entries.has(to)) entries.set(to, helper);
  writeSetting(db, key, Object.fromEntries(entries), nowMs);
  return conflict;
}

const idOf = (entry: unknown): unknown =>
  typeof entry === "object" && entry !== null ? Reflect.get(entry, "bundleId") : undefined;

/** `callOffers.mutedApps`: a list of `{ bundleId, name }`, once each. */
function moveMuted(db: Database, from: string, to: string, name: string, nowMs: number): void {
  const value = readSetting(db, "callOffers.mutedApps");
  if (!Array.isArray(value)) return;
  if (!value.some((entry) => idOf(entry) === from)) return;
  const out: unknown[] = [];
  for (const entry of value) {
    const moved = idOf(entry) === from ? { bundleId: to, name } : entry;
    if (out.some((kept) => idOf(kept) === idOf(moved))) continue;
    out.push(moved);
  }
  writeSetting(db, "callOffers.mutedApps", out, nowMs);
}

/** Moves everything that cites `helper` to `app`, then removes the helper's row. */
function mergeInto(db: Database, helper: AppRow, app: AppRow, nowMs: number): string[] {
  const conflicts: string[] = [];
  for (const [table, column] of [
    ["process_incarnations", "app_id"],
    ["track_runs", "app_id"],
    ["speech_regions", "attributed_app_id"],
    ["foreground_spans", "app_id"],
    ["web_plays", "app_id"],
    ["episodes", "primary_app_id"],
    ["calls", "app_id"],
    ["listens", "app_id"],
  ] as const) {
    db.statement(`UPDATE ${table} SET ${column} = ? WHERE ${column} = ?`).run(app.id, helper.id);
  }
  // The ids are for display and matching: calls and listens name the app.
  db.statement("UPDATE calls SET bundle_id = ? WHERE bundle_id = ?").run(
    app.bundleId,
    helper.bundleId,
  );
  db.statement("UPDATE listens SET bundle_id = ? WHERE bundle_id = ?").run(
    app.bundleId,
    helper.bundleId,
  );
  for (const table of ["sondine_dictations", "sondine_dictation_marks"] as const) {
    db.statement(`UPDATE ${table} SET app_bundle_id = ? WHERE app_bundle_id = ?`).run(
      app.bundleId,
      helper.bundleId,
    );
  }
  // One « recognise voices » rule per app: the latest choice stays.
  const rules = db
    .statement(
      `SELECT id, app_id, recognize, updated_at_ms FROM identity_rules
       WHERE scope = 'app' AND app_id IN (?, ?) ORDER BY updated_at_ms DESC, id DESC`,
    )
    .all(helper.id, app.id);
  const latest = rules[0];
  if (latest !== undefined) {
    const older = rules[1];
    if (older !== undefined && int(latest, "recognize") !== int(older, "recognize")) {
      conflicts.push(`identity_rules:${app.bundleId}`);
    }
    db.statement(
      "DELETE FROM identity_rules WHERE scope = 'app' AND app_id IN (?, ?) AND id != ?",
    ).run(helper.id, app.id, int(latest, "id"));
    db.statement("UPDATE identity_rules SET app_id = ? WHERE id = ?").run(
      app.id,
      int(latest, "id"),
    );
  }

  const name = app.name ?? app.bundleId;
  moveAppZones(db, helper.bundleId, { bundleId: app.bundleId, name }, nowMs);
  moveMuted(db, helper.bundleId, app.bundleId, name, nowMs);
  for (const key of ["dictation.apps", "dictation.text", "dictation.text.past"]) {
    if (moveKey(db, key, helper.bundleId, app.bundleId, nowMs))
      conflicts.push(`${key}:${app.bundleId}`);
  }

  db.statement(
    "UPDATE apps SET first_seen_ms = min(first_seen_ms, ?), last_seen_ms = max(last_seen_ms, ?) WHERE id = ?",
  ).run(helper.firstSeenMs, helper.lastSeenMs, app.id);
  db.statement("DELETE FROM apps WHERE id = ?").run(helper.id);
  return conflicts;
}

/**
 * The episodes an app row stands in, as `loadEpisodeApps` finds an episode's
 * apps: its primary app, the apps of its regions' runs and attributions, and
 * the calls of a call or mixed episode.
 */
function citedEpisodes(db: Database, appId: number): number[] {
  return db
    .statement(
      `SELECT id FROM episodes WHERE primary_app_id = :app
       UNION
       SELECT er.episode_id FROM episode_regions er
         JOIN speech_regions r ON r.id = er.speech_region_id
         JOIN track_runs t ON t.id = r.track_run_id
       WHERE t.app_id = :app OR r.attributed_app_id = :app
       UNION
       SELECT e.id FROM episodes e
         JOIN calls c ON c.app_id = :app AND c.started_wall_ms <= coalesce(e.ended_at_ms, c.started_wall_ms)
           AND coalesce(c.ended_wall_ms, e.started_at_ms) >= e.started_at_ms
       WHERE e.context IN ('call', 'mixed')`,
    )
    .all({ app: appId })
    .map((row) => int(row, "id"));
}

/** A member slice of an episode, for `m`/`r`: from its start to its end, or its region's. */
const SLICES = `FROM episode_regions m JOIN speech_regions r ON r.id = m.speech_region_id
  WHERE m.episode_id = :episode`;
const SLICE_END = "coalesce(m.slice_sample_end, r.sample_end, 9007199254740991)";

/**
 * Whether the user put something of their own into the episode: a note, a
 * link, an image, a file or an annotation (`context_items`), a tag, a
 * sentence corrected by hand, or their word on a journal line (a commitment
 * marked done, not one or corrected, a « Fait ? » declined). What Sondine
 * wrote alone (the journal, the commitments it proposed) does not count.
 */
function userAddedTo(db: Database, episodeId: number): boolean {
  const overlapping = (table: string, extra = "") =>
    `EXISTS (SELECT 1 ${SLICES} AND EXISTS (SELECT 1 FROM ${table} x
       WHERE x.track_run_id = r.track_run_id ${extra}
         AND x.sample_start < ${SLICE_END} AND x.sample_end > m.slice_sample_start))`;
  const anchored = (table: string) =>
    `EXISTS (SELECT 1 ${SLICES} AND EXISTS (SELECT 1 FROM ${table} x
       WHERE x.track_run_id = r.track_run_id
         AND x.anchor_sample >= m.slice_sample_start AND x.anchor_sample < ${SLICE_END}))`;
  const row = db
    .statement(
      `SELECT ${[
        anchored("context_items"),
        anchored("recording_tags"),
        overlapping(
          "user_assertions",
          "AND x.kind = 'transcript_edit' AND x.revoked_at_ms IS NULL",
        ),
        overlapping("journal_mark_spans"),
        overlapping("journal_done_decline_spans"),
      ].join(" OR ")} AS added`,
    )
    .get({ episode: episodeId });
  return row !== undefined && int(row, "added") === 1;
}

/**
 * Erases what an app's helper recorded while a zone at « Rien » was on for the
 * app (Téo's choice, 2026-12-23, ADR 026): the episodes the merge left in
 * `pending`, through the path that drops such a recording at its close
 * (`dropRecordingsKeepingNothing`: « Garder l'audio » keeps one, a recording
 * made before or after the zone is not touched), but for an episode the user
 * added something of their own to (`userAddedTo`). The list is emptied in the
 * same transaction: a stop before leaves it whole, a second call does nothing.
 * The caller scrubs the chunks and owes the rest of « Supprimer », as for a
 * pass's deletions.
 */
export function dropMergedHelperRecordings(db: Database, nowMs: number): DroppedEpisodes {
  return transaction(db, () => {
    const value = readSetting(db, MERGED_HELPERS_KEY);
    const record = typeof value === "object" && value !== null ? value : null;
    const pending: unknown = record === null ? undefined : Reflect.get(record, "pending");
    if (!Array.isArray(pending) || pending.length === 0) return { episodeIds: [], chunks: [] };
    const ids = pending.filter((id): id is number => Number.isSafeInteger(id));
    // What the user added keeps its episode: « Rien » takes its audio, they may delete it.
    const spared = ids.filter((id) => userAddedTo(db, id));
    const dropped = dropRecordingsKeepingNothing(
      db,
      ids.filter((id) => !spared.includes(id)),
      nowMs,
    );
    writeSetting(
      db,
      MERGED_HELPERS_KEY,
      { ...record, pending: [], dropped: dropped.episodeIds.length, spared: spared.length },
      nowMs,
    );
    return dropped;
  });
}

/**
 * Merges, once, the apps named after a helper of theirs into their app: a row
 * whose id ends with a Chromium helper suffix and whose name is a helper's
 * (« Discord Helper (Renderer) »). Its app is the row of the id without the
 * suffix, or a new one named before « Helper ». Episodes, regions, runs,
 * calls, listens, spans, voices rules, zones, muted call apps and dictation
 * rules follow; nothing is deleted but the helper's row. A row with a helper's
 * id but not its name (`….helper` named « MiragePlay ») stays: it may be an
 * app of its own.
 */
export function mergeHelperApps(db: Database, nowMs: number): HelperMergeReport | null {
  return transaction(db, () => {
    if (readSetting(db, MERGED_HELPERS_KEY) !== undefined) return null;
    const merged: HelperMerge[] = [];
    const kept: string[] = [];
    const conflicts: string[] = [];
    const episodes = new Set<number>();
    const rows = db
      .statement("SELECT id, bundle_id, name, first_seen_ms, last_seen_ms FROM apps ORDER BY id")
      .all()
      .map((row) => ({
        id: int(row, "id"),
        bundleId: str(row, "bundle_id"),
        name: strOrNull(row, "name"),
        firstSeenMs: int(row, "first_seen_ms"),
        lastSeenMs: int(row, "last_seen_ms"),
      }));
    for (const helper of rows) {
      const base = helperAppBase(helper.bundleId);
      if (base === null) continue;
      const appName = HELPER_NAME.exec(helper.name ?? "")?.[1];
      if (appName === undefined) {
        kept.push(helper.bundleId);
        continue;
      }
      let app = readApp(db, base);
      if (app === null) {
        const inserted = db
          .statement(
            `INSERT INTO apps (bundle_id, name, first_seen_ms, last_seen_ms) VALUES (?, ?, ?, ?)
             RETURNING id`,
          )
          .get(base, appName, helper.firstSeenMs, helper.lastSeenMs);
        const id = inserted === undefined ? null : intOrNull(inserted, "id");
        if (id === null) continue;
        app = {
          id,
          bundleId: base,
          name: appName,
          firstSeenMs: helper.firstSeenMs,
          lastSeenMs: helper.lastSeenMs,
        };
      }
      for (const id of citedEpisodes(db, helper.id)) episodes.add(id);
      conflicts.push(...mergeInto(db, helper, app, nowMs));
      merged.push({ from: helper.bundleId, to: base });
    }
    // Kept for good: an event the old helper left names the app (`recordedAppId`).
    // `pending`: the episodes to read again for « Rien » (`dropMergedHelperRecordings`).
    writeSetting(
      db,
      MERGED_HELPERS_KEY,
      { atMs: nowMs, merged, pending: [...episodes].toSorted((a, b) => a - b) },
      nowMs,
    );
    return { merged, kept, conflicts, episodes: episodes.size };
  });
}
