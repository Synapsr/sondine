import type { Database } from "./database";
import type { EpisodeApp } from "./episode-sources";
import { appColumns, appOf, segmentAppIdSql } from "./foreground";
import { int, intOrNull, str, type Row } from "./rows";
import { compileSearch } from "./search";

// The dictations' history (ADR 056): every dictation episode, whatever app
// dictated it (Sondine, Hex…), newest first across days, with its text, how
// long it lasted, the app it was said to when known (ADR 022) and whether its
// audio is still kept. Sondine's own dictations are one row each (amended
// 2026-12-10): an episode that holds several said close together is split
// along their own spans (the helper's `listen` of each, or the run of one
// said during a pause), its grouping untouched; each says whether it was
// cancelled. A dictation made under a zone's hold was never kept, so it is
// never here.

/** A dictation's own span inside its episode: the row is that part of it. */
export interface DictationPart {
  readonly fromMs: number;
  readonly toMs: number;
}

export interface DictationHistoryItem {
  readonly episodeId: number;
  readonly startedAtMs: number;
  readonly endedAtMs: number | null;
  /** The span of the episode this row is; null when the row is all of it. */
  readonly part: DictationPart | null;
  /** The app that dictated it: Sondine, Hex… */
  readonly dictatedBy: EpisodeApp | null;
  /** The app in front when it was said, where its text went; null when unknown. */
  readonly saidTo: EpisodeApp | null;
  /** Its transcript, whole: what was said; empty while it is not transcribed. */
  readonly text: string;
  /**
   * What was pasted when a cleanup changed what was said (ADR 064), shown in
   * its place, « Brut » copying `text`; null otherwise.
   */
  readonly pasted: string | null;
  /** Retention or a private zone took its audio: it cannot be heard again. */
  readonly audioGone: boolean;
  /** Cancelled after speech was heard: kept, never pasted. */
  readonly cancelled: boolean;
}

/**
 * Where a page starts: older than this episode, or, with `skip`, this same
 * episode past its first `skip` rows (one holding more dictations than a page).
 */
export interface DictationHistoryCursor {
  readonly startedAtMs: number;
  readonly episodeId: number;
  readonly skip?: number;
}

export interface DictationHistoryOptions {
  /** Rows wanted, at most; a page cuts an episode only when that one alone holds more. */
  readonly limit: number;
  readonly before?: DictationHistoryCursor;
  /** Words its text holds, as Search finds them: accents and case ignored. */
  readonly query?: string;
  /** Only those dictated by this app (a bundle id). */
  readonly dictatedBy?: string;
}

export function dictationHistory(
  db: Database,
  options: DictationHistoryOptions,
): {
  readonly items: DictationHistoryItem[];
  /** Where the next page starts; null on the last page. */
  readonly next: DictationHistoryCursor | null;
} {
  const where = ["e.context = 'dictation'"];
  const params: (string | number)[] = [];
  const skip = options.before?.skip ?? 0;
  if (options.before !== undefined) {
    // A bounded seek on the dictations' index, its rowid the tie-break; the same episode again past `skip`.
    where.push(skip > 0 ? "(e.started_at_ms, e.id) <= (?, ?)" : "(e.started_at_ms, e.id) < (?, ?)");
    params.push(options.before.startedAtMs, options.before.episodeId);
  }
  if (options.dictatedBy !== undefined) {
    where.push("e.primary_app_id = (SELECT id FROM apps WHERE bundle_id = ?)");
    params.push(options.dictatedBy);
  }
  const query = options.query?.trim() ?? "";
  let match: string | null = null;
  if (query !== "") {
    // The search's own index and normalization (accents, case, numbers), as Search reads it.
    match = compileSearch(db, query, { prefix: true }).match;
    if (match === null) return { items: [], next: null };
    where.push(
      `e.id IN (SELECT s.episode_id FROM segments_fts JOIN segments s ON s.id = segments_fts.rowid
         WHERE segments_fts MATCH ?)`,
    );
    params.push(match);
  }
  const episodes = db
    .statement(
      `SELECT e.id, e.started_at_ms, e.ended_at_ms, e.audio_gone_at_ms,
         d.bundle_id AS dictated_bundle_id, coalesce(d.name, d.bundle_id) AS dictated_name
       FROM episodes e
       LEFT JOIN apps d ON d.id = e.primary_app_id
       WHERE ${where.join(" AND ")}
       ORDER BY e.started_at_ms DESC, e.id DESC
       LIMIT ?`,
    )
    .all(...params, options.limit + 1)
    .map(episodeOf);
  const rows = rowsOf(db, episodes.slice(0, options.limit), match);
  const items: DictationHistoryItem[] = [];
  let last: EpisodeRow | null = null;
  for (const [index, episode] of episodes.slice(0, options.limit).entries()) {
    const from = index === 0 && options.before?.episodeId === episode.id ? skip : 0;
    const own = (rows.get(episode.id) ?? []).slice(from);
    if (items.length + own.length > options.limit) {
      // Whole episodes, unless this one alone holds more than a page: its next rows come next.
      if (items.length > 0) break;
      items.push(...own.slice(0, options.limit));
      return {
        items,
        next: {
          startedAtMs: episode.startedAtMs,
          episodeId: episode.id,
          skip: from + options.limit,
        },
      };
    }
    items.push(...own);
    last = episode;
  }
  const more = last !== null && episodes.indexOf(last) < episodes.length - 1;
  return {
    items,
    next: more && last !== null ? { startedAtMs: last.startedAtMs, episodeId: last.id } : null,
  };
}

interface EpisodeRow {
  readonly id: number;
  readonly startedAtMs: number;
  readonly endedAtMs: number | null;
  readonly audioGone: boolean;
  readonly dictatedBy: EpisodeApp | null;
}

const episodeOf = (row: Row): EpisodeRow => ({
  id: int(row, "id"),
  startedAtMs: int(row, "started_at_ms"),
  endedAtMs: intOrNull(row, "ended_at_ms"),
  audioGone: row["audio_gone_at_ms"] !== null,
  dictatedBy: appOf({ app_bundle_id: row["dictated_bundle_id"], app_name: row["dictated_name"] }),
});

interface Span {
  readonly fromMs: number;
  readonly toMs: number;
  readonly cancelled: boolean;
  readonly saidTo: EpisodeApp | null;
  readonly pasted: string | null;
}

interface Line {
  readonly id: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
  readonly app: EpisodeApp | null;
}

/**
 * Each episode's rows, newest first: one per Sondine dictation it holds when
 * it holds several, else one for all of it. `match`: only the rows whose
 * text the search finds, when an episode is split.
 */
function rowsOf(
  db: Database,
  episodes: readonly EpisodeRow[],
  match: string | null,
): Map<number, DictationHistoryItem[]> {
  const out = new Map<number, DictationHistoryItem[]>();
  if (episodes.length === 0) return out;
  const ids = JSON.stringify(episodes.map((episode) => episode.id));
  const spans = new Map<number, Span[]>();
  for (const row of db
    .statement(
      // Sondine's dictations: the helper's listen of each, or a paused one's own run.
      `SELECT x.value AS episode_id, sp.started_wall_ms, sp.ended_wall_ms,
         coalesce(k.cancelled, 0) AS cancelled, k.pasted_text, ${appColumns("a")}
       FROM json_each(?) x
       JOIN episodes e ON e.id = x.value
       JOIN (SELECT uid, started_wall_ms, ended_wall_ms FROM listens
               WHERE bundle_id = 'app.sondine' AND end_reason = 'ended'
             UNION ALL
             SELECT uid, started_wall_ms, ended_wall_ms FROM sondine_dictation_marks
               WHERE paused = 1) sp
         ON sp.started_wall_ms < coalesce(e.ended_at_ms, 9e15)
        AND sp.ended_wall_ms > e.started_at_ms
       LEFT JOIN sondine_dictation_marks k ON k.uid = sp.uid
       LEFT JOIN apps a ON a.bundle_id = k.app_bundle_id
       -- Sondine's episodes only: another app's dictation is never cut along Sondine's spans.
       WHERE e.primary_app_id = (SELECT id FROM apps WHERE bundle_id = 'app.sondine')
         -- A dictation deleted from its row (a passage over its span) is no row any more.
         AND NOT EXISTS (SELECT 1 FROM deleted_ranges dr
           WHERE dr.wall_start_ms <= sp.started_wall_ms + 250
             AND dr.wall_end_ms >= sp.ended_wall_ms - 250)
       ORDER BY sp.started_wall_ms`,
    )
    .all(ids)) {
    const episodeId = int(row, "episode_id");
    spans.set(episodeId, [
      ...(spans.get(episodeId) ?? []),
      {
        fromMs: int(row, "started_wall_ms"),
        toMs: int(row, "ended_wall_ms"),
        cancelled: int(row, "cancelled") !== 0,
        saidTo: appOf(row),
        pasted: typeof row["pasted_text"] === "string" ? row["pasted_text"] : null,
      },
    ]);
  }
  const lines = new Map<number, Line[]>();
  for (const row of db
    .statement(
      `SELECT s.id, s.episode_id, s.start_ms, s.end_ms, s.text, ${appColumns("a")}
       FROM json_each(?) x
       JOIN segments s ON s.episode_id = x.value
       LEFT JOIN apps a ON a.id = ${segmentAppIdSql("s")}
       ORDER BY s.start_ms, s.seq, s.id`,
    )
    .all(ids)) {
    const episodeId = int(row, "episode_id");
    lines.set(episodeId, [
      ...(lines.get(episodeId) ?? []),
      {
        id: int(row, "id"),
        startMs: int(row, "start_ms"),
        endMs: int(row, "end_ms"),
        text: str(row, "text"),
        app: appOf(row),
      },
    ]);
  }
  const found =
    match === null
      ? null
      : new Set(
          db
            .statement(
              `SELECT s.id FROM segments_fts JOIN segments s ON s.id = segments_fts.rowid
               WHERE segments_fts MATCH ? AND s.episode_id IN (SELECT value FROM json_each(?))`,
            )
            .all(match, ids)
            .map((row) => int(row, "id")),
        );
  for (const episode of episodes) {
    out.set(
      episode.id,
      episodeRows(episode, spans.get(episode.id) ?? [], lines.get(episode.id) ?? [], found),
    );
  }
  return out;
}

/** One episode's rows, newest first. */
function episodeRows(
  episode: EpisodeRow,
  spans: readonly Span[],
  lines: readonly Line[],
  found: ReadonlySet<number> | null,
): DictationHistoryItem[] {
  const base = {
    episodeId: episode.id,
    dictatedBy: episode.dictatedBy,
    audioGone: episode.audioGone,
  };
  if (spans.length <= 1) {
    const span = spans[0];
    return [
      {
        ...base,
        startedAtMs: episode.startedAtMs,
        endedAtMs: episode.endedAtMs,
        part: null,
        saidTo: lines[0]?.app ?? span?.saidTo ?? null,
        text: lines.map((line) => line.text).join(" "),
        pasted: span?.pasted ?? null,
        cancelled: span?.cancelled ?? false,
      },
    ];
  }
  // Each sentence to the dictation it was said in, else the nearest: no text is lost.
  const owned = spans.map((): Line[] => []);
  for (const line of lines) {
    let best = 0;
    let bestScore = -Infinity;
    for (const [index, span] of spans.entries()) {
      const overlap = Math.min(line.endMs, span.toMs) - Math.max(line.startMs, span.fromMs);
      const middle = (line.startMs + line.endMs) / 2;
      const distance =
        middle < span.fromMs ? span.fromMs - middle : Math.max(0, middle - span.toMs);
      const score = overlap > 0 ? overlap : -distance;
      if (score > bestScore) {
        best = index;
        bestScore = score;
      }
    }
    owned[best]?.push(line);
  }
  return spans
    .map((span, index): DictationHistoryItem & { readonly lines: readonly Line[] } => {
      const mine = owned[index] ?? [];
      return {
        ...base,
        startedAtMs: span.fromMs,
        endedAtMs: span.toMs,
        part: { fromMs: span.fromMs, toMs: span.toMs },
        saidTo: mine[0]?.app ?? span.saidTo,
        text: mine.map((line) => line.text).join(" "),
        pasted: span.pasted,
        cancelled: span.cancelled,
        lines: mine,
      };
    })
    .filter((row) => found === null || row.lines.some((line) => found.has(line.id)))
    .toReversed()
    .map(({ lines: _lines, ...row }) => row);
}

/**
 * Whether any of these episodes is a dictation: what a pass, a publication or
 * an edit touched, read by primary key, never the whole history.
 */
export function touchesDictations(db: Database, episodeIds: readonly number[]): boolean {
  if (episodeIds.length === 0) return false;
  return (
    db
      .statement(
        `SELECT 1 AS touched FROM episodes
         WHERE id IN (SELECT value FROM json_each(?)) AND context = 'dictation' LIMIT 1`,
      )
      .get(JSON.stringify(episodeIds)) !== undefined
  );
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

/**
 * A dictation's text, for « Copier »: its episode's whole, or one row's when
 * `part` is that row's span; null when it is no dictation or has no text.
 */
export function dictationEpisodeText(
  db: Database,
  episodeId: number,
  part?: DictationPart,
  /** What was said, rather than what was pasted when a cleanup changed it (ADR 064). */
  said = false,
): string | null {
  const episode = db
    .statement(
      `SELECT e.id, e.started_at_ms, e.ended_at_ms, e.audio_gone_at_ms,
         NULL AS dictated_bundle_id, NULL AS dictated_name
       FROM episodes e WHERE e.id = ? AND e.context = 'dictation'`,
    )
    .get(episodeId);
  if (episode === undefined) return null;
  const rows = rowsOf(db, [episodeOf(episode)], null).get(episodeId) ?? [];
  const row =
    part === undefined
      ? null
      : rows.find((entry) => entry.part?.fromMs === part.fromMs && entry.part.toMs === part.toMs);
  const text =
    part === undefined
      ? rows
          .toReversed()
          .map((entry) => (said ? entry.text : (entry.pasted ?? entry.text)))
          .join(" ")
      : said
        ? row?.text
        : (row?.pasted ?? row?.text);
  return text !== undefined && text.trim() !== "" ? text : null;
}
