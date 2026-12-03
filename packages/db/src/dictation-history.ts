import type { Database } from "./database";
import type { EpisodeApp } from "./episode-sources";
import { appColumns, appOf, segmentAppIdSql } from "./foreground";
import { int, intOrNull, str } from "./rows";
import { compileSearch } from "./search";

// The dictations' history (ADR 056): every dictation episode, whatever app
// dictated it (Sondine, Hex…), newest first across days, with its text, how
// long it lasted, the app it was said to when known (ADR 022) and whether its
// audio is still kept. A dictation made during a pause was never kept, so it
// is never here.

export interface DictationHistoryItem {
  readonly episodeId: number;
  readonly startedAtMs: number;
  readonly endedAtMs: number | null;
  /** The app that dictated it: Sondine, Hex… */
  readonly dictatedBy: EpisodeApp | null;
  /** The app in front when it was said, where its text went; null when unknown. */
  readonly saidTo: EpisodeApp | null;
  /** Its transcript, whole; empty while it is not transcribed. */
  readonly text: string;
  /** Retention or a private zone took its audio: it cannot be heard again. */
  readonly audioGone: boolean;
}

export interface DictationHistoryOptions {
  readonly limit: number;
  /** Older than this one: the next page. */
  readonly before?: { readonly startedAtMs: number; readonly episodeId: number };
  /** Words its text holds, as Search finds them: accents and case ignored. */
  readonly query?: string;
  /** Only those dictated by this app (a bundle id). */
  readonly dictatedBy?: string;
}

export function dictationHistory(
  db: Database,
  options: DictationHistoryOptions,
): { readonly items: DictationHistoryItem[]; readonly more: boolean } {
  const where = ["e.context = 'dictation'"];
  const params: (string | number)[] = [];
  if (options.before !== undefined) {
    // A bounded seek on the dictations' index, its rowid the tie-break.
    where.push("(e.started_at_ms, e.id) < (?, ?)");
    params.push(options.before.startedAtMs, options.before.episodeId);
  }
  if (options.dictatedBy !== undefined) {
    where.push("e.primary_app_id = (SELECT id FROM apps WHERE bundle_id = ?)");
    params.push(options.dictatedBy);
  }
  const query = options.query?.trim() ?? "";
  if (query !== "") {
    // The search's own index and normalization (accents, case, numbers), as Search reads it.
    const match = compileSearch(db, query, { prefix: true }).match;
    if (match === null) return { items: [], more: false };
    where.push(
      `e.id IN (SELECT s.episode_id FROM segments_fts JOIN segments s ON s.id = segments_fts.rowid
         WHERE segments_fts MATCH ?)`,
    );
    params.push(match);
  }
  const rows = db
    .statement(
      `SELECT e.id, e.started_at_ms, e.ended_at_ms, e.audio_gone_at_ms,
         d.bundle_id AS dictated_bundle_id, coalesce(d.name, d.bundle_id) AS dictated_name,
         (SELECT group_concat(text, ' ') FROM (SELECT s.text FROM segments s
            WHERE s.episode_id = e.id ORDER BY s.start_ms, s.seq, s.id)) AS text
       FROM episodes e
       LEFT JOIN apps d ON d.id = e.primary_app_id
       WHERE ${where.join(" AND ")}
       ORDER BY e.started_at_ms DESC, e.id DESC
       LIMIT ?`,
    )
    .all(...params, options.limit + 1);
  const page = rows.slice(0, options.limit);
  const saidTo = saidToOf(
    db,
    page.map((row) => int(row, "id")),
  );
  const items = page.map((row) => ({
    episodeId: int(row, "id"),
    startedAtMs: int(row, "started_at_ms"),
    endedAtMs: intOrNull(row, "ended_at_ms"),
    dictatedBy: appOf({ app_bundle_id: row["dictated_bundle_id"], app_name: row["dictated_name"] }),
    saidTo: saidTo.get(int(row, "id")) ?? null,
    text: typeof row["text"] === "string" ? str(row, "text") : "",
    audioGone: row["audio_gone_at_ms"] !== null,
  }));
  return { items, more: rows.length > options.limit };
}

/** The app in front for each dictation's first sentence (ADR 022), in one query. */
function saidToOf(db: Database, episodeIds: readonly number[]): Map<number, EpisodeApp> {
  const out = new Map<number, EpisodeApp>();
  if (episodeIds.length === 0) return out;
  const rows = db
    .statement(
      `SELECT x.value AS episode_id, ${appColumns("a")}
       FROM json_each(?) x
       JOIN segments s ON s.id = (SELECT f.id FROM segments f WHERE f.episode_id = x.value
         ORDER BY f.start_ms, f.seq, f.id LIMIT 1)
       JOIN apps a ON a.id = ${segmentAppIdSql("s")}`,
    )
    .all(JSON.stringify(episodeIds));
  for (const row of rows) {
    const app = appOf(row);
    if (app !== null) out.set(int(row, "episode_id"), app);
  }
  return out;
}

/**
 * Changes whenever a dictation is kept, transcribed, changed or deleted: the
 * window reads the history again when it moves.
 */
export function dictationHistoryRevision(db: Database): string {
  const row = db
    .statement(
      `SELECT count(*) AS n, coalesce(max(e.updated_at_ms), 0) AS updated,
         (SELECT count(*) FROM segments s JOIN episodes x ON x.id = s.episode_id
          WHERE x.context = 'dictation') AS sentences
       FROM episodes e WHERE e.context = 'dictation'`,
    )
    .get();
  return row === undefined
    ? "0"
    : `${int(row, "n")}:${int(row, "updated")}:${int(row, "sentences")}`;
}

/** The apps that dictated something kept, for the history's filter, by name. */
export function dictationHistoryApps(db: Database): EpisodeApp[] {
  return db
    .statement(
      `SELECT DISTINCT ${appColumns("a")} FROM episodes e JOIN apps a ON a.id = e.primary_app_id
       WHERE e.context = 'dictation' ORDER BY app_name`,
    )
    .all()
    .flatMap((row) => {
      const app = appOf(row);
      return app === null ? [] : [app];
    });
}

/** A dictation's whole text, for « Recoller »; null when it is no dictation or has no text. */
export function dictationEpisodeText(db: Database, episodeId: number): string | null {
  const row = db
    .statement(
      `SELECT group_concat(text, ' ') AS text FROM (SELECT s.text FROM segments s
         JOIN episodes e ON e.id = s.episode_id AND e.context = 'dictation'
         WHERE s.episode_id = ? ORDER BY s.start_ms, s.seq, s.id)`,
    )
    .get(episodeId);
  const text = row?.["text"];
  return typeof text === "string" && text.trim() !== "" ? text : null;
}
