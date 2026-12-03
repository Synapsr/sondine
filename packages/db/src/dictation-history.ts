import type { Database } from "./database";
import type { EpisodeApp } from "./episode-sources";
import { appColumns, appOf, segmentAppIdSql } from "./foreground";
import { int, intOrNull, str } from "./rows";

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
  /** Words its text holds, case ignored. */
  readonly query?: string;
  /** Only those dictated by this app (a bundle id). */
  readonly dictatedBy?: string;
}

const escapeLike = (text: string) => text.replace(/[\\%_]/g, (char) => `\\${char}`);

export function dictationHistory(
  db: Database,
  options: DictationHistoryOptions,
): { readonly items: DictationHistoryItem[]; readonly more: boolean } {
  const where = ["e.context = 'dictation'"];
  const params: (string | number)[] = [];
  if (options.before !== undefined) {
    where.push("(e.started_at_ms < ? OR (e.started_at_ms = ? AND e.id < ?))");
    params.push(options.before.startedAtMs, options.before.startedAtMs, options.before.episodeId);
  }
  if (options.dictatedBy !== undefined) {
    where.push("d.bundle_id = ?");
    params.push(options.dictatedBy);
  }
  const query = options.query?.trim() ?? "";
  if (query !== "") {
    where.push(
      `EXISTS (SELECT 1 FROM segments q WHERE q.episode_id = e.id
         AND lower(q.text) LIKE '%' || lower(?) || '%' ESCAPE '\\')`,
    );
    params.push(escapeLike(query));
  }
  const rows = db
    .statement(
      `SELECT e.id, e.started_at_ms, e.ended_at_ms, e.audio_gone_at_ms,
         d.bundle_id AS dictated_bundle_id, coalesce(d.name, d.bundle_id) AS dictated_name,
         (SELECT group_concat(text, ' ') FROM (SELECT s.text FROM segments s
            WHERE s.episode_id = e.id ORDER BY s.start_ms, s.seq, s.id)) AS text
       FROM episodes e LEFT JOIN apps d ON d.id = e.primary_app_id
       WHERE ${where.join(" AND ")}
       ORDER BY e.started_at_ms DESC, e.id DESC
       LIMIT ?`,
    )
    .all(...params, options.limit + 1);
  const items = rows.slice(0, options.limit).map((row) => ({
    episodeId: int(row, "id"),
    startedAtMs: int(row, "started_at_ms"),
    endedAtMs: intOrNull(row, "ended_at_ms"),
    dictatedBy: appOf({ app_bundle_id: row["dictated_bundle_id"], app_name: row["dictated_name"] }),
    saidTo: saidToOf(db, int(row, "id")),
    text: typeof row["text"] === "string" ? str(row, "text") : "",
    audioGone: row["audio_gone_at_ms"] !== null,
  }));
  return { items, more: rows.length > options.limit };
}

/** The app in front for the dictation's first sentence (ADR 022). */
function saidToOf(db: Database, episodeId: number): EpisodeApp | null {
  const row = db
    .statement(
      `SELECT ${appColumns("a")} FROM segments s JOIN apps a ON a.id = ${segmentAppIdSql("s")}
       WHERE s.episode_id = ? ORDER BY s.start_ms, s.seq LIMIT 1`,
    )
    .get(episodeId);
  return row === undefined ? null : appOf(row);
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
