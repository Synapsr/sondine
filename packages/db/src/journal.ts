import { createHash } from "node:crypto";
import { journalTextSimilarity, sameCommitmentWords } from "@sondine/core";
import { transaction, type Database } from "./database";
import { loadRunSpeakers, loadSelfSpeakers } from "./episode-sources";
import { captureJournalMarks, type JournalMarksState } from "./journal-undo";
import { journalEpisodeSql, loadJournalSource } from "./journal-input";
import { resolveSpeakers, type Person } from "./people";
import { int, intOrNull, oneOfValues, str, strOrNull, type Row } from "./rows";
import { knownVoices, readsAsPerson, shownSelf, voiceMatches, type KnownVoices } from "./voices";
import {
  journalBriefStatuses,
  journalDoneVerdicts,
  journalItemKinds,
  journalMarkStatuses,
  type JournalBriefStatus,
  type JournalDoneVerdict,
  type JournalItemKind,
  type JournalMarkStatus,
} from "./schema/enums";
import type { JournalRunMetrics } from "./schema/journal";

// The daily journal's store (ADR 028): its derived queue, its attempts and
// their publication, its reading with the user's marks applied.

/** Failed passes over one transcript with one configuration before the queue gives up on it. */
export const JOURNAL_MAX_FAILURES = 3;

/** A local day the user asked for, `[fromMs, toMs)`. */
export interface JournalRange {
  readonly fromMs: number;
  readonly toMs: number;
  /**
   * « Réécrire ce jour »: what was written before this time is written
   * again, by whoever writes the journal now.
   */
  readonly rewriteBeforeMs?: number;
}

/**
 * An episode to write: no current journal with this key written since
 * `:since` (0, or a day's rewrite), and fewer failures since then on its
 * transcript. The key is the prompt's version: who writes (this Mac or the
 * user's Claude) is the user's choice for what comes next, and never makes
 * a written journal old by itself.
 */
/**
 * A run's key is the prompt's version; one written before 2026-11-11 carries
 * it at the end of a longer key (`engine@1|model@1|journal-prompt/2`), and
 * is as current.
 */
const sameKey = `(r.config_key = :key OR r.config_key LIKE '%|' || :key)`;

const needsJournal = `${journalEpisodeSql}
  AND NOT EXISTS (SELECT 1 FROM journal_runs r
    WHERE r.episode_id = e.id AND r.status = 'published' AND r.stale = 0 AND ${sameKey}
      AND r.started_at_ms >= :since)
  AND (SELECT count(*) FROM journal_runs r
    JOIN episode_analysis ea ON ea.episode_id = e.id AND ea.stage = 'asr'
    WHERE r.episode_id = e.id AND r.status = 'failed' AND ${sameKey}
      AND r.asr_run_id = ea.run_id AND r.started_at_ms >= :since) < :maxFailures`;

/**
 * The next episode to write: in a day the user asked for first, then the
 * newest. Null when every eligible episode has a current journal or has
 * failed `JOURNAL_MAX_FAILURES` times on its transcript.
 */
export function nextJournalEpisode(
  db: Database,
  configKey: string,
  requested: readonly JournalRange[] = [],
): { readonly episodeId: number; readonly requested: boolean } | null {
  for (const range of requested) {
    const row = db
      .statement(
        `SELECT e.id FROM episodes e WHERE e.started_at_ms >= :from AND e.started_at_ms < :to
         AND ${needsJournal} ORDER BY e.started_at_ms DESC, e.id DESC LIMIT 1`,
      )
      .get({
        from: range.fromMs,
        to: range.toMs,
        key: configKey,
        since: range.rewriteBeforeMs ?? 0,
        maxFailures: JOURNAL_MAX_FAILURES,
      });
    if (row !== undefined) return { episodeId: int(row, "id"), requested: true };
  }
  const row = db
    .statement(
      `SELECT e.id FROM episodes e WHERE ${needsJournal}
       ORDER BY e.started_at_ms DESC, e.id DESC LIMIT 1`,
    )
    .get({ key: configKey, since: 0, maxFailures: JOURNAL_MAX_FAILURES });
  return row === undefined ? null : { episodeId: int(row, "id"), requested: false };
}

/**
 * A journal this Mac wrote while the user's Claude, their chosen writer, did
 * not answer (`fallback` in its metrics): written again by Claude once it
 * answers, newest first. Null when none is left.
 */
export function nextJournalFallback(
  db: Database,
  configKey: string,
): { readonly episodeId: number } | null {
  const row = db
    .statement(
      `SELECT e.id FROM episodes e JOIN journal_runs r ON r.episode_id = e.id
       WHERE r.status = 'published' AND r.stale = 0 AND ${sameKey}
         AND json_extract(r.metrics, '$.fallback') = 1 AND ${journalEpisodeSql}
       ORDER BY e.started_at_ms DESC, e.id DESC LIMIT 1`,
    )
    .get({ key: configKey });
  return row === undefined ? null : { episodeId: int(row, "id") };
}

/** Episodes of `[fromMs, toMs)` still to write, and those that failed for good. */
export function journalPending(
  db: Database,
  configKey: string,
  range: JournalRange,
): { readonly pending: number; readonly failed: number } {
  const row = db
    .statement(
      `SELECT
         (SELECT count(*) FROM episodes e WHERE e.started_at_ms >= :from AND e.started_at_ms < :to
            AND ${needsJournal}) AS pending,
         (SELECT count(*) FROM episodes e WHERE e.started_at_ms >= :from AND e.started_at_ms < :to
            AND ${journalEpisodeSql}
            AND NOT EXISTS (SELECT 1 FROM journal_runs r WHERE r.episode_id = e.id
              AND r.status = 'published' AND ${sameKey} AND r.started_at_ms >= :since)
            AND (SELECT count(*) FROM journal_runs r
              JOIN episode_analysis ea ON ea.episode_id = e.id AND ea.stage = 'asr'
              WHERE r.episode_id = e.id AND r.status = 'failed' AND ${sameKey}
                AND r.asr_run_id = ea.run_id AND r.started_at_ms >= :since) >= :maxFailures) AS failed`,
    )
    .get({
      from: range.fromMs,
      to: range.toMs,
      key: configKey,
      since: range.rewriteBeforeMs ?? 0,
      maxFailures: JOURNAL_MAX_FAILURES,
    });
  return {
    pending: row === undefined ? 0 : int(row, "pending"),
    failed: row === undefined ? 0 : int(row, "failed"),
  };
}

export interface StartJournalRunInput {
  readonly episodeId: number;
  readonly asrRunId: number;
  readonly inputHash: string;
  readonly configKey: string;
  readonly engineId: string;
  readonly modelSha256: string | null;
  readonly speakerRefs: Readonly<Record<string, string>>;
  readonly nowMs: number;
}

/** A durable attempt, written before the model runs: a crash leaves it to `recoverJournalRuns`. */
export function startJournalRun(db: Database, input: StartJournalRunInput): number {
  const result = db
    .statement(
      `INSERT INTO journal_runs (episode_id, asr_run_id, input_hash, config_key, engine_id,
         model_sha256, status, speaker_refs, started_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?)`,
    )
    .run(
      input.episodeId,
      input.asrRunId,
      input.inputHash,
      input.configKey,
      input.engineId,
      input.modelSha256,
      JSON.stringify(input.speakerRefs),
      input.nowMs,
    );
  return Number(result.lastInsertRowid);
}

/** A failed attempt counts toward `JOURNAL_MAX_FAILURES`; a cancelled one does not. */
export function finishJournalRun(
  db: Database,
  runId: number,
  outcome: {
    readonly status: "failed" | "cancelled";
    readonly errorCode: string;
    readonly metrics: JournalRunMetrics;
    readonly nowMs: number;
  },
): void {
  db.statement(
    `UPDATE journal_runs SET status = ?, error_code = ?, metrics = ?, finished_at_ms = ?
     WHERE id = ? AND status = 'running'`,
  ).run(outcome.status, outcome.errorCode, JSON.stringify(outcome.metrics), outcome.nowMs, runId);
}

/** At start: attempts a stopped core left running are abandoned, never counted as failures. */
export function recoverJournalRuns(db: Database, nowMs: number): number {
  return Number(
    db
      .statement(
        `UPDATE journal_runs SET status = 'abandoned', finished_at_ms = ? WHERE status = 'running'`,
      )
      .run(nowMs).changes,
  );
}

export interface JournalItemInput {
  readonly kind: JournalItemKind;
  readonly text: string;
  readonly whoRef: string | null;
  readonly toRef: string | null;
  readonly due: string | null;
  readonly dueText: string | null;
  readonly segmentIds: readonly number[];
}

/** What a voice said it already did (`done`), kept to offer « Fait ? » on an open commitment. */
export interface JournalDoneInput {
  readonly text: string;
  readonly whoRef: string | null;
  readonly toRef: string | null;
  readonly segmentIds: readonly number[];
}

export type JournalPublishResult =
  | { readonly published: true; readonly items: number }
  | {
      readonly published: false;
      readonly reason: "run_missing" | "stale_input" | "bad_citation";
    };

/**
 * Publishes an attempt in one transaction, only while what it read still
 * holds: its row is there and running (a deleted sentence deleted it), and
 * the episode's input hashes the same now. Every citation must name a
 * sentence of that transcript. Older runs of the episode go, their items
 * with them.
 */
export function publishJournalRun(
  db: Database,
  input: {
    readonly runId: number;
    readonly items: readonly JournalItemInput[];
    /** What voices said they already did. */
    readonly done?: readonly JournalDoneInput[];
    readonly metrics: JournalRunMetrics;
    readonly timeZone: string;
    readonly nowMs: number;
  },
): JournalPublishResult {
  return transaction(db, (): JournalPublishResult => {
    const run = db
      .statement(
        `SELECT episode_id, asr_run_id, input_hash FROM journal_runs
         WHERE id = ? AND status = 'running'`,
      )
      .get(input.runId);
    if (run === undefined) return { published: false, reason: "run_missing" };
    const episodeId = int(run, "episode_id");
    const source = loadJournalSource(db, episodeId, input.timeZone, input.nowMs);
    if (
      source === null ||
      source.asrRunId !== int(run, "asr_run_id") ||
      source.inputHash !== str(run, "input_hash")
    ) {
      return { published: false, reason: "stale_input" };
    }
    const startOf = new Map(source.input.lines.map((line) => [line.segmentId, line.startMs]));
    const done = input.done ?? [];
    if (
      [...input.items, ...done].some(
        (item) => item.segmentIds.length === 0 || item.segmentIds.some((id) => !startOf.has(id)),
      )
    ) {
      return { published: false, reason: "bad_citation" };
    }
    // The commitments as the user sees them now, with their marks: a
    // commitment said twice and written once below takes their word.
    const episodeStart = db
      .statement("SELECT started_at_ms FROM episodes WHERE id = ?")
      .get(episodeId);
    const before =
      episodeStart === undefined
        ? []
        : readJournalItems(db, {
            fromMs: int(episodeStart, "started_at_ms"),
            toMs: int(episodeStart, "started_at_ms") + 1,
            kind: "commitment",
          })
            .items.filter((item) => item.itemId !== null && item.episodeId === episodeId)
            .map((item) => ({ item, spans: itemSpans(db, item.itemId ?? 0) }));
    db.statement("DELETE FROM journal_runs WHERE episode_id = ? AND id <> ?").run(
      episodeId,
      input.runId,
    );
    const insertItem = db.statement(
      `INSERT INTO journal_items (run_id, episode_id, kind, seq, text, who_ref, to_ref, due,
         due_text, start_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertCitation = db.statement(
      "INSERT INTO journal_citations (item_id, ord, segment_id) VALUES (?, ?, ?)",
    );
    for (const [seq, item] of input.items.entries()) {
      const startMs = Math.min(...item.segmentIds.map((id) => startOf.get(id) ?? Infinity));
      const itemId = Number(
        insertItem.run(
          input.runId,
          episodeId,
          item.kind,
          seq,
          item.text,
          item.whoRef,
          item.toRef,
          item.due,
          item.dueText,
          startMs,
        ).lastInsertRowid,
      );
      for (const [ord, segmentId] of item.segmentIds.entries()) {
        insertCitation.run(itemId, ord, segmentId);
      }
      if (item.kind === "commitment") {
        keepCopiesWord(
          db,
          itemId,
          { text: item.text, who: item.whoRef, to: item.toRef },
          before,
          input.nowMs,
        );
      }
    }
    const insertDone = db.statement(
      `INSERT INTO journal_done (run_id, episode_id, text, who_ref, to_ref, start_ms)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    const citeDone = db.statement(
      "INSERT INTO journal_done_citations (done_id, ord, segment_id) VALUES (?, ?, ?)",
    );
    for (const line of done) {
      const startMs = Math.min(...line.segmentIds.map((id) => startOf.get(id) ?? Infinity));
      const doneId = Number(
        insertDone.run(input.runId, episodeId, line.text, line.whoRef, line.toRef, startMs)
          .lastInsertRowid,
      );
      for (const [ord, segmentId] of line.segmentIds.entries()) {
        citeDone.run(doneId, ord, segmentId);
      }
    }
    db.statement(
      `UPDATE journal_runs SET status = 'published', metrics = ?, finished_at_ms = ? WHERE id = ?`,
    ).run(JSON.stringify(input.metrics), input.nowMs, input.runId);
    return { published: true, items: input.items.length };
  });
}

/**
 * A commitment said twice, written as one now (ADR 028, « Un engagement dit
 * deux fois »). A copy the user removed while keeping the other meant « this
 * one is extra », not « no commitment »: once they are one, that removal is
 * undone (its mark back to open, its other words kept). Removed copies only:
 * the one stays removed.
 */
function keepCopiesWord(
  db: Database,
  itemId: number,
  { text, who, to }: { text: string; who: string | null; to: string | null },
  before: readonly { readonly item: StoredJournalItem; readonly spans: readonly MarkSpan[] }[],
  nowMs: number,
): void {
  const spans = itemSpans(db, itemId);
  const copies = before.filter(
    ({ item, spans: cited }) =>
      item.whoRef === who &&
      item.toRef === to &&
      cited.some((span) => spans.some((other) => overlaps(span, other))) &&
      sameCommitmentWords(item.text, text),
  );
  if (copies.length < 2) return;
  if (copies.every(({ item }) => item.status === "dismissed")) return;
  for (const { item } of copies) {
    if (item.status !== "dismissed" || item.markId === null) continue;
    db.statement("UPDATE journal_marks SET status = 'open', updated_at_ms = ? WHERE id = ?").run(
      nowMs,
      item.markId,
    );
    db.statement(
      `DELETE FROM journal_marks WHERE id = ? AND status = 'open' AND text IS NULL
         AND due_edited = 0`,
    ).run(item.markId);
  }
}

// A commitment's brief (ADR 028, "A commitment's brief").

/**
 * A published, current journal with commitments no brief was asked for: in
 * an episode the journal still shows. `:since` is 0, or a day's rewrite.
 */
/**
 * What a brief is written with, and how far back one of another version or
 * writer is written again: a commitment without one gets one, however old;
 * a change of model or of writer reaches only the recent ones (`sinceMs`).
 */
export interface BriefKeys {
  /** The journal's version: only a current journal's commitments get briefs. */
  readonly journal: string;
  /** The brief's version and writer (`journal-brief/1|provider`). */
  readonly brief: string;
  readonly sinceMs: number;
}

/** A commitment with no brief, or a recent one with a brief of another version or writer. */
const wantsBrief = (alias: string) =>
  `(${alias}.brief_status IS NULL OR (${alias}.brief_config IS NOT :briefKey
    AND ${alias}.start_ms >= :since))`;

const needsBrief = `r.status = 'published' AND r.stale = 0 AND ${sameKey}
  AND EXISTS (SELECT 1 FROM journal_items i
    WHERE i.run_id = r.id AND i.kind = 'commitment' AND ${wantsBrief("i")})
  AND ${journalEpisodeSql}`;

/**
 * The next journal whose commitments want a brief: in a day the user asked
 * for first, then the newest. Null when none does.
 */
export function nextJournalBrief(
  db: Database,
  keys: BriefKeys,
  requested: readonly JournalRange[] = [],
  options: {
    /** Conversations left aside (the user's sort, paused). */
    readonly skip?: { readonly fromMs: number; readonly toMs: number } | null;
  } = {},
): {
  readonly episodeId: number;
  readonly runId: number;
  readonly startedAtMs: number;
  readonly requested: boolean;
} | null {
  const pick = (range: JournalRange | null) =>
    db
      .statement(
        `SELECT r.id AS run_id, e.id, e.started_at_ms FROM journal_runs r
         JOIN episodes e ON e.id = r.episode_id
         WHERE ${needsBrief} AND (:from IS NULL OR (e.started_at_ms >= :from AND e.started_at_ms < :to))
           AND (:skipFrom IS NULL OR e.started_at_ms < :skipFrom OR e.started_at_ms >= :skipTo)
         ORDER BY e.started_at_ms DESC, e.id DESC LIMIT 1`,
      )
      .get({
        key: keys.journal,
        briefKey: keys.brief,
        since: keys.sinceMs,
        from: range?.fromMs ?? null,
        to: range?.toMs ?? null,
        skipFrom: options.skip?.fromMs ?? null,
        skipTo: options.skip?.toMs ?? null,
      });
  const found = (row: Row, asked: boolean) => ({
    episodeId: int(row, "id"),
    runId: int(row, "run_id"),
    startedAtMs: int(row, "started_at_ms"),
    requested: asked,
  });
  for (const range of requested) {
    const row = pick(range);
    if (row !== undefined) return found(row, true);
  }
  const row = pick(null);
  return row === undefined ? null : found(row, false);
}

/** Commitments of `[fromMs, toMs)` still waiting for a brief. */
export function journalBriefPending(db: Database, keys: BriefKeys, range: JournalRange): number {
  const row = db
    .statement(
      `SELECT count(*) AS n FROM journal_runs r JOIN episodes e ON e.id = r.episode_id
       JOIN journal_items w ON w.run_id = r.id AND w.kind = 'commitment' AND ${wantsBrief("w")}
       WHERE ${needsBrief} AND e.started_at_ms >= :from AND e.started_at_ms < :to`,
    )
    .get({
      key: keys.journal,
      briefKey: keys.brief,
      since: keys.sinceMs,
      from: range.fromMs,
      to: range.toMs,
    });
  return row === undefined ? 0 : int(row, "n");
}

export interface JournalBriefTarget {
  readonly itemId: number;
  /** The journal's words for it, voices as `{P2}`. */
  readonly text: string;
  readonly whoRef: string | null;
  readonly toRef: string | null;
  readonly segmentIds: readonly number[];
}

/**
 * A published run's commitments that want a brief, and the hash of the
 * transcript it read; null when the run is no longer published.
 */
export function journalBriefTargets(
  db: Database,
  runId: number,
  keys: BriefKeys,
): { readonly inputHash: string; readonly targets: readonly JournalBriefTarget[] } | null {
  const run = db
    .statement(`SELECT input_hash FROM journal_runs WHERE id = ? AND status = 'published'`)
    .get(runId);
  if (run === undefined) return null;
  const citations = db.statement(
    "SELECT segment_id FROM journal_citations WHERE item_id = ? ORDER BY ord",
  );
  const targets = db
    .statement(
      `SELECT id, text, who_ref, to_ref FROM journal_items i
       WHERE run_id = :run AND kind = 'commitment' AND ${wantsBrief("i")} ORDER BY seq`,
    )
    .all({ run: runId, briefKey: keys.brief, since: keys.sinceMs })
    .map((row) => ({
      itemId: int(row, "id"),
      text: str(row, "text"),
      whoRef: strOrNull(row, "who_ref"),
      toRef: strOrNull(row, "to_ref"),
      segmentIds: citations.all(int(row, "id")).map((citation) => int(citation, "segment_id")),
    }));
  return { inputHash: str(run, "input_hash"), targets };
}

export type JournalBriefInput =
  | {
      readonly itemId: number;
      readonly status: "written";
      readonly title: string;
      readonly context: string | null;
      readonly segmentIds: readonly number[];
    }
  | { readonly itemId: number; readonly status: "unsaid"; readonly segmentIds: readonly number[] }
  | { readonly itemId: number; readonly status: "refused" | "failed" };

export type JournalBriefSaveResult =
  | { readonly saved: true; readonly items: number }
  | { readonly saved: false; readonly reason: "run_missing" | "stale_input" | "bad_citation" };

/**
 * Stores briefs in one transaction, only while what they read still holds:
 * the run is published, not stale, its items are there, and the episode's
 * transcript hashes as the run read it. Every citation names a sentence of
 * that transcript. An item that has a brief keeps it.
 */
export function saveJournalBriefs(
  db: Database,
  input: {
    readonly runId: number;
    /** The version and writer that wrote them, and how far back they replace others. */
    readonly keys: BriefKeys;
    readonly briefs: readonly JournalBriefInput[];
    readonly timeZone: string;
    readonly nowMs: number;
  },
): JournalBriefSaveResult {
  return transaction(db, (): JournalBriefSaveResult => {
    const run = db
      .statement(
        `SELECT episode_id, asr_run_id, input_hash FROM journal_runs
         WHERE id = ? AND status = 'published' AND stale = 0`,
      )
      .get(input.runId);
    if (run === undefined) return { saved: false, reason: "run_missing" };
    const source = loadJournalSource(db, int(run, "episode_id"), input.timeZone, input.nowMs);
    if (
      source === null ||
      source.asrRunId !== int(run, "asr_run_id") ||
      source.inputHash !== str(run, "input_hash")
    ) {
      return { saved: false, reason: "stale_input" };
    }
    const sentences = new Set(source.input.lines.map((line) => line.segmentId));
    if (
      input.briefs.some(
        (brief) =>
          "segmentIds" in brief &&
          (brief.segmentIds.length === 0 || brief.segmentIds.some((id) => !sentences.has(id))),
      )
    ) {
      return { saved: false, reason: "bad_citation" };
    }
    const update = db.statement(
      `UPDATE journal_items SET brief_status = :status, brief_title = :title,
         brief_context = :context, brief_config = :briefKey
       WHERE id = :item AND run_id = :run AND kind = 'commitment' AND ${wantsBrief("journal_items")}`,
    );
    const forget = db.statement("DELETE FROM journal_brief_citations WHERE item_id = ?");
    const cite = db.statement(
      "INSERT INTO journal_brief_citations (item_id, ord, segment_id) VALUES (?, ?, ?)",
    );
    let items = 0;
    for (const brief of input.briefs) {
      const title = brief.status === "written" ? brief.title : null;
      const context = brief.status === "written" ? brief.context : null;
      const changed = update.run({
        status: brief.status,
        title,
        context,
        briefKey: input.keys.brief,
        since: input.keys.sinceMs,
        item: brief.itemId,
        run: input.runId,
      }).changes;
      if (Number(changed) === 0) continue;
      items += 1;
      // A brief of another version goes with the sentences it rested on.
      forget.run(brief.itemId);
      if ("segmentIds" in brief) {
        for (const [ord, segmentId] of brief.segmentIds.entries()) {
          cite.run(brief.itemId, ord, segmentId);
        }
      }
    }
    return { saved: true, items };
  });
}

/**
 * A run's commitments still without a brief keep their title for good
 * (`failed`): what the brief would read changed (a person's words, ADR
 * 050), or the model failed on them. Asked again only when the journal is
 * written again.
 */
export function skipJournalBriefs(db: Database, runId: number, keys: BriefKeys): number {
  return transaction(db, () => {
    const items = db
      .statement(
        `SELECT id FROM journal_items i
         WHERE run_id = :run AND kind = 'commitment' AND ${wantsBrief("i")}`,
      )
      .all({ run: runId, briefKey: keys.brief, since: keys.sinceMs })
      .map((row) => int(row, "id"));
    const skip = db.statement(
      `UPDATE journal_items SET brief_status = 'failed', brief_title = NULL,
         brief_context = NULL, brief_config = ? WHERE id = ?`,
    );
    const forget = db.statement("DELETE FROM journal_brief_citations WHERE item_id = ?");
    for (const id of items) {
      skip.run(keys.brief, id);
      forget.run(id);
    }
    return items.length;
  });
}

/**
 * Briefs of every status stored, by status: the bench's and the logs'
 * counts, never a word.
 */
export function journalBriefCounts(
  db: Database,
): Readonly<Record<JournalBriefStatus | "none", number>> {
  const counts: Record<JournalBriefStatus | "none", number> = {
    written: 0,
    unsaid: 0,
    refused: 0,
    failed: 0,
    none: 0,
  };
  for (const row of db
    .statement(
      `SELECT coalesce(brief_status, 'none') AS status, count(*) AS n FROM journal_items
       WHERE kind = 'commitment' GROUP BY 1`,
    )
    .all()) {
    const status = str(row, "status");
    if (status === "none") counts.none = int(row, "n");
    else counts[oneOfValues(row, "status", journalBriefStatuses)] = int(row, "n");
  }
  return counts;
}

// « Fait ? »: what a later conversation says is done (ADR 028, "What is done").

/** A done line with its voices read now: who did it, to whom, as the window would name them. */
export interface StoredJournalDone {
  readonly doneId: number;
  readonly episodeId: number;
  readonly text: string;
  readonly whoRef: string | null;
  readonly toRef: string | null;
  readonly startMs: number;
  readonly citations: readonly JournalCitation[];
  readonly voices: Readonly<Record<string, JournalVoice>>;
}

/** The done lines of current journals of episodes that started within `[fromMs, toMs)`. */
export function loadJournalDone(db: Database, range: JournalRange): StoredJournalDone[] {
  const rows = db
    .statement(
      `SELECT d.id, d.episode_id, d.text, d.who_ref, d.to_ref, d.start_ms, r.asr_run_id,
         r.speaker_refs
       FROM journal_done d
       JOIN journal_runs r ON r.id = d.run_id AND r.status = 'published' AND r.stale = 0
       JOIN episodes e ON e.id = d.episode_id
       WHERE e.started_at_ms >= ? AND e.started_at_ms < ? AND ${journalEpisodeSql}
       ORDER BY d.start_ms`,
    )
    .all(range.fromMs, range.toMs);
  const cache = new Map<number, Map<string, JournalVoice>>();
  let known: KnownVoices | null = null;
  const references = () => (known ??= knownVoices(db));
  return rows.map((row) => {
    const refs: unknown = JSON.parse(str(row, "speaker_refs"));
    const speakerRefs: Record<string, string> = {};
    if (typeof refs === "object" && refs !== null) {
      for (const [ref, label] of Object.entries(refs)) {
        if (typeof label === "string") speakerRefs[ref] = label;
      }
    }
    const doneId = int(row, "id");
    const episodeId = int(row, "episode_id");
    return {
      doneId,
      episodeId,
      text: str(row, "text"),
      whoRef: strOrNull(row, "who_ref"),
      toRef: strOrNull(row, "to_ref"),
      startMs: int(row, "start_ms"),
      citations: db
        .statement(
          `SELECT s.id, s.episode_id, s.start_ms, s.end_ms, s.speaker_label, s.text
           FROM journal_done_citations c JOIN segments s ON s.id = c.segment_id
           WHERE c.done_id = ? ORDER BY c.ord`,
        )
        .all(doneId)
        .map((sentence) => ({
          segmentId: int(sentence, "id"),
          episodeId: int(sentence, "episode_id"),
          startMs: int(sentence, "start_ms"),
          endMs: int(sentence, "end_ms"),
          speakerLabel: strOrNull(sentence, "speaker_label"),
          text: str(sentence, "text"),
        })),
      voices: voicesOf(db, episodeId, int(row, "asr_run_id"), speakerRefs, cache, references),
    };
  });
}

/** One side of a « Fait ? » as the window shows it: the words, their sentences, and who. */
export interface DoneSide {
  readonly words: string;
  readonly sentences: readonly string[];
  /** The person who does it: `@self`, `person:<id>`, or null when nobody is known. */
  readonly doer: string | null;
  readonly owed: string | null;
}

/**
 * Who a voice is, as « Fait ? » pairs people: the user, a named person or one
 * Sondine recognized (ADR 030), by their stable id; null when nobody is known.
 * Two people with the same name stay two.
 */
export function journalPersonKey(
  ref: string | null,
  voices: Readonly<Record<string, JournalVoice>>,
): string | null {
  if (ref === null) return null;
  const voice = voices[ref];
  if (voice === undefined) return null;
  if (voice.self) return "@self";
  if (voice.personId !== null) return `person:${voice.personId}`;
  const guess = voice.guess;
  if (guess?.recognized !== true) return null;
  return guess.person.isSelf ? "@self" : `person:${guess.person.id}`;
}

/**
 * A commitment's side: the words the window shows (the user's, else its
 * brief's once written, else the journal's) and the sentences they rest on.
 */
export function commitmentDoneSide(item: StoredJournalItem): DoneSide {
  const brief = item.brief;
  const shown =
    item.edited || brief === null || brief.title === null || brief.citations.length === 0
      ? { words: item.text, citations: item.citations }
      : { words: brief.title, citations: brief.citations };
  return {
    words: shown.words,
    sentences: shown.citations.map((citation) => citation.text),
    doer: journalPersonKey(item.whoRef, item.voices),
    owed: journalPersonKey(item.toRef, item.voices),
  };
}

export function doneLineSide(line: StoredJournalDone): DoneSide {
  return {
    words: line.text,
    sentences: line.citations.map((citation) => citation.text),
    doer: journalPersonKey(line.whoRef, line.voices),
    owed: journalPersonKey(line.toRef, line.voices),
  };
}

/** What a « Fait ? » answer read: when either side's words, sentences or people change, it is old. */
export function doneFingerprint(promise: DoneSide, done: DoneSide): string {
  return createHash("sha256")
    .update(JSON.stringify([promise, done]))
    .digest("hex");
}

/** Each pair a check answered: the fingerprint of what it read, and whether Claude answered. */
export function journalDoneChecks(
  db: Database,
): Map<string, { readonly fingerprint: string; readonly byProvider: boolean }> {
  return new Map(
    db
      .statement("SELECT done_id, item_id, fingerprint, by_provider FROM journal_done_checks")
      .all()
      .map((row) => [
        `${int(row, "done_id")}:${int(row, "item_id")}`,
        { fingerprint: str(row, "fingerprint"), byProvider: int(row, "by_provider") === 1 },
      ]),
  );
}

/** A commitment as the window reads it now, or null when it is gone or no longer shown. */
function commitmentNow(db: Database, itemId: number): StoredJournalItem | null {
  const row = db
    .statement(
      `SELECT e.started_at_ms FROM journal_items i JOIN episodes e ON e.id = i.episode_id
       WHERE i.id = ? AND i.kind = 'commitment'`,
    )
    .get(itemId);
  if (row === undefined) return null;
  const at = int(row, "started_at_ms");
  return (
    loadJournalItems(db, { fromMs: at, toMs: at + 1, kind: "commitment" }).find(
      (item) => item.itemId === itemId,
    ) ?? null
  );
}

/** A done line as it reads now, or null when it is gone, stale or its episode no longer shown. */
function doneNow(db: Database, doneId: number): StoredJournalDone | null {
  const row = db
    .statement(
      `SELECT e.started_at_ms FROM journal_done d JOIN episodes e ON e.id = d.episode_id
       WHERE d.id = ?`,
    )
    .get(doneId);
  if (row === undefined) return null;
  const at = int(row, "started_at_ms");
  return (
    loadJournalDone(db, { fromMs: at, toMs: at + 1 }).find((line) => line.doneId === doneId) ?? null
  );
}

/**
 * Stores the model's answers on pairs, each only while both sides still read
 * as it read them (`fingerprint`): a side changed, gone, stale or no longer
 * shown stores nothing. A later answer replaces an earlier one.
 */
export function saveJournalDoneChecks(
  db: Database,
  checks: readonly {
    readonly doneId: number;
    readonly itemId: number;
    readonly verdict: JournalDoneVerdict;
    readonly fingerprint: string;
    /** The user's Claude answered: offered to the user. */
    readonly byProvider: boolean;
  }[],
  nowMs: number,
): number {
  return transaction(db, () => {
    const upsert = db.statement(
      `INSERT INTO journal_done_checks (done_id, item_id, verdict, fingerprint, by_provider,
         made_at_ms)
       VALUES (:done, :item, :verdict, :fingerprint, :by, :now)
       ON CONFLICT (done_id, item_id) DO UPDATE SET verdict = excluded.verdict,
         fingerprint = excluded.fingerprint, by_provider = excluded.by_provider,
         made_at_ms = excluded.made_at_ms`,
    );
    let stored = 0;
    for (const check of checks) {
      if (!journalDoneVerdicts.includes(check.verdict)) continue;
      const item = commitmentNow(db, check.itemId);
      const line = doneNow(db, check.doneId);
      if (item === null || line === null || item.stale || item.status !== "open") continue;
      if (doneFingerprint(commitmentDoneSide(item), doneLineSide(line)) !== check.fingerprint) {
        continue;
      }
      stored += Number(
        upsert.run({
          done: check.doneId,
          item: check.itemId,
          verdict: check.verdict,
          fingerprint: check.fingerprint,
          by: check.byProvider ? 1 : 0,
          now: nowMs,
        }).changes,
      );
    }
    return stored;
  });
}

/** The audio of a done line's sentences. */
function doneSpans(db: Database, doneId: number): MarkSpan[] {
  return db
    .statement(
      `SELECT s.track_run_id, s.sample_start, s.sample_end, s.start_ms, s.end_ms
       FROM journal_done_citations c JOIN segments s ON s.id = c.segment_id
       WHERE c.done_id = ? ORDER BY c.ord`,
    )
    .all(doneId)
    .map((row) => ({
      trackRunId: int(row, "track_run_id"),
      sampleStart: int(row, "sample_start"),
      sampleEnd: int(row, "sample_end"),
      wallStartMs: int(row, "start_ms"),
      wallEndMs: int(row, "end_ms"),
    }));
}

/** The user's « Non » anchored to audio over some of `spans` on `side`. */
function declinesOver(
  db: Database,
  side: "promise" | "done",
  spans: readonly MarkSpan[],
): Set<number> {
  const query = db.statement(
    `SELECT decline_id FROM journal_done_decline_spans
     WHERE side = ? AND track_run_id = ? AND sample_start < ?
       AND max(sample_end, sample_start + 1) > ?`,
  );
  const out = new Set<number>();
  for (const span of spans) {
    for (const row of query.all(
      side,
      span.trackRunId,
      Math.max(span.sampleEnd, span.sampleStart + 1),
      span.sampleStart,
    )) {
      out.add(int(row, "decline_id"));
    }
  }
  return out;
}

/** Whether the user said no to this commitment being done by this line: anchored to both sides' audio. */
export function journalDoneDeclined(db: Database, itemId: number, doneId: number): boolean {
  const promise = declinesOver(db, "promise", itemSpans(db, itemId));
  if (promise.size === 0) return false;
  for (const id of declinesOver(db, "done", doneSpans(db, doneId)))
    if (promise.has(id)) return true;
  return false;
}

/**
 * The user's « Non » to a « Fait ? »: anchored to the audio of the
 * commitment's sentences and of the done line's, so it holds when either
 * journal is written again, and goes with a tombstone over any of them.
 * Its id; null when a side is gone.
 */
export function declineJournalDone(
  db: Database,
  input: { readonly itemId: number; readonly doneId: number; readonly nowMs: number },
): number | null {
  return transaction(db, () => {
    const promise = itemSpans(db, input.itemId);
    const done = doneSpans(db, input.doneId);
    if (promise.length === 0 || done.length === 0) return null;
    const declineId = Number(
      db.statement("INSERT INTO journal_done_declines (created_at_ms) VALUES (?)").run(input.nowMs)
        .lastInsertRowid,
    );
    const insert = db.statement(
      `INSERT OR IGNORE INTO journal_done_decline_spans (decline_id, side, track_run_id,
         sample_start, sample_end, wall_start_ms, wall_end_ms) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const [side, spans] of [
      ["promise", promise],
      ["done", done],
    ] as const) {
      for (const span of spans) {
        insert.run(
          declineId,
          side,
          span.trackRunId,
          span.sampleStart,
          span.sampleEnd,
          span.wallStartMs,
          span.wallEndMs,
        );
      }
    }
    return declineId;
  });
}

// Reading.

export interface JournalCitation {
  readonly segmentId: number;
  readonly episodeId: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly speakerLabel: string | null;
  readonly text: string;
}

export interface JournalMark {
  readonly id: number;
  readonly kind: JournalItemKind;
  readonly status: JournalMarkStatus;
  readonly text: string | null;
  readonly due: string | null;
  readonly dueEdited: boolean;
  readonly generatedText: string;
  /** The user's last word on it: of two copies' marks, the later wins. */
  readonly updatedAtMs: number;
}

/** The voices of an item's transcript, by ref: a name when one is read, the user, an ordinal. */
export interface JournalVoice {
  /** The transcript's speaker label, as its sentences carry it. */
  readonly label: string;
  readonly name: string | null;
  /** The person it is named as, by id: stable when two share a name. */
  readonly personId: number | null;
  readonly self: boolean;
  readonly ordinal: number | null;
  /**
   * Whom Sondine takes an unnamed voice for, at 80 % or more (ADR 030):
   * shown to confirm, never written into a line.
   */
  readonly guess: {
    readonly person: Person;
    readonly confidence: number;
    readonly recognized: boolean;
  } | null;
}

export interface StoredJournalItem {
  /** Null for a mark whose line the model no longer writes: the user's word stands alone. */
  readonly itemId: number | null;
  readonly markId: number | null;
  readonly episodeId: number;
  readonly kind: JournalItemKind;
  /** The model's text, or the user's; voices as `{P2}`. */
  readonly text: string;
  readonly edited: boolean;
  readonly status: JournalMarkStatus;
  readonly whoRef: string | null;
  readonly toRef: string | null;
  readonly due: string | null;
  readonly dueText: string | null;
  readonly startMs: number;
  readonly stale: boolean;
  readonly citations: readonly JournalCitation[];
  readonly voices: Readonly<Record<string, JournalVoice>>;
  /** The language the pass wrote it in (`fr`, `en`); null for the user's words alone, or when unknown. */
  readonly language: string | null;
  /** A commitment's brief, when one was written; null otherwise. */
  readonly brief: StoredJournalBrief | null;
  /**
   * An open commitment a later conversation says is done (« Fait ? »), as
   * the model read it: offered, never applied. Null otherwise.
   */
  readonly doneHint: StoredDoneHint | null;
}

export interface StoredDoneHint {
  readonly doneId: number;
  readonly episodeId: number;
  readonly startMs: number;
  /** What was done, voices as `{P2}` of its own conversation. */
  readonly text: string;
  readonly citations: readonly JournalCitation[];
}

/**
 * A commitment in a few words of its own (`written`), or the word that its
 * lines never say what it is about (`unsaid`); voices as `{P2}`.
 */
export interface StoredJournalBrief {
  readonly status: "written" | "unsaid";
  /**
   * Written by the user's Claude: shown. One written on this Mac is kept,
   * not shown, until it measures reliable (Téo, 2026-12-03).
   */
  readonly byProvider: boolean;
  readonly title: string | null;
  readonly context: string | null;
  readonly citations: readonly JournalCitation[];
}

interface ItemRow {
  readonly itemId: number;
  readonly episodeId: number;
  readonly asrRunId: number;
  readonly kind: JournalItemKind;
  readonly text: string;
  readonly whoRef: string | null;
  readonly toRef: string | null;
  readonly due: string | null;
  readonly dueText: string | null;
  readonly startMs: number;
  readonly stale: boolean;
  readonly speakerRefs: Readonly<Record<string, string>>;
  readonly language: string | null;
  readonly briefStatus: JournalBriefStatus | null;
  readonly briefTitle: string | null;
  readonly briefContext: string | null;
  readonly briefConfig: string | null;
}

const itemColumns = `i.id, i.episode_id, r.asr_run_id, i.kind, i.text, i.who_ref, i.to_ref, i.due,
  i.due_text, i.start_ms, r.stale, r.speaker_refs,
  json_extract(r.metrics, '$.language') AS language, i.brief_status, i.brief_title, i.brief_context,
  i.brief_config`;

function itemRow(row: Row): ItemRow {
  const refs: unknown = JSON.parse(str(row, "speaker_refs"));
  const speakerRefs: Record<string, string> = {};
  if (typeof refs === "object" && refs !== null) {
    for (const [ref, label] of Object.entries(refs)) {
      if (typeof label === "string") speakerRefs[ref] = label;
    }
  }
  return {
    itemId: int(row, "id"),
    episodeId: int(row, "episode_id"),
    asrRunId: int(row, "asr_run_id"),
    kind: oneOfValues(row, "kind", journalItemKinds),
    text: str(row, "text"),
    whoRef: strOrNull(row, "who_ref"),
    toRef: strOrNull(row, "to_ref"),
    due: strOrNull(row, "due"),
    dueText: strOrNull(row, "due_text"),
    startMs: int(row, "start_ms"),
    stale: int(row, "stale") === 1,
    speakerRefs,
    language: typeof row["language"] === "string" ? row["language"] : null,
    briefStatus:
      strOrNull(row, "brief_status") === null
        ? null
        : oneOfValues(row, "brief_status", journalBriefStatuses),
    briefTitle: strOrNull(row, "brief_title"),
    briefContext: strOrNull(row, "brief_context"),
    briefConfig: strOrNull(row, "brief_config"),
  };
}

function citationsOf(
  db: Database,
  itemId: number,
  table: "journal_citations" | "journal_brief_citations" = "journal_citations",
): JournalCitation[] {
  return db
    .statement(
      `SELECT s.id, s.episode_id, s.start_ms, s.end_ms, s.speaker_label, s.text
       FROM ${table} c JOIN segments s ON s.id = c.segment_id
       WHERE c.item_id = ? ORDER BY c.ord`,
    )
    .all(itemId)
    .map((row) => ({
      segmentId: int(row, "id"),
      episodeId: int(row, "episode_id"),
      startMs: int(row, "start_ms"),
      endMs: int(row, "end_ms"),
      speakerLabel: strOrNull(row, "speaker_label"),
      text: str(row, "text"),
    }));
}

interface MarkSpan {
  readonly trackRunId: number;
  readonly sampleStart: number;
  readonly sampleEnd: number;
  readonly wallStartMs: number;
  readonly wallEndMs: number;
}

function marksBetween(
  db: Database,
  fromMs: number,
  toMs: number,
  kind: JournalItemKind | null,
): { mark: JournalMark; spans: MarkSpan[] }[] {
  const rows = db
    .statement(
      `SELECT DISTINCT m.id, m.kind, m.status, m.text, m.due, m.due_edited, m.generated_text, m.updated_at_ms
       FROM journal_marks m JOIN journal_mark_spans s ON s.mark_id = m.id
       WHERE s.wall_start_ms >= ? AND s.wall_start_ms < ? AND (? IS NULL OR m.kind = ?)`,
    )
    .all(fromMs, toMs, kind, kind);
  return rows.map((row) => ({
    mark: markOf(row),
    spans: db
      .statement(
        `SELECT track_run_id, sample_start, sample_end, wall_start_ms, wall_end_ms
         FROM journal_mark_spans WHERE mark_id = ? ORDER BY wall_start_ms`,
      )
      .all(int(row, "id"))
      .map((span) => ({
        trackRunId: int(span, "track_run_id"),
        sampleStart: int(span, "sample_start"),
        sampleEnd: int(span, "sample_end"),
        wallStartMs: int(span, "wall_start_ms"),
        wallEndMs: int(span, "wall_end_ms"),
      })),
  }));
}

function markOf(row: Row): JournalMark {
  return {
    id: int(row, "id"),
    kind: oneOfValues(row, "kind", journalItemKinds),
    status: oneOfValues(row, "status", journalMarkStatuses),
    text: strOrNull(row, "text"),
    due: strOrNull(row, "due"),
    dueEdited: int(row, "due_edited") === 1,
    generatedText: str(row, "generated_text"),
    updatedAtMs: int(row, "updated_at_ms"),
  };
}

/** The spans of an item's cited sentences, on their tracks. */
function itemSpans(db: Database, itemId: number): MarkSpan[] {
  return db
    .statement(
      `SELECT s.track_run_id, s.sample_start, s.sample_end, s.start_ms, s.end_ms
       FROM journal_citations c JOIN segments s ON s.id = c.segment_id
       WHERE c.item_id = ? ORDER BY c.ord`,
    )
    .all(itemId)
    .map((row) => ({
      trackRunId: int(row, "track_run_id"),
      sampleStart: int(row, "sample_start"),
      sampleEnd: int(row, "sample_end"),
      wallStartMs: int(row, "start_ms"),
      wallEndMs: int(row, "end_ms"),
    }));
}

const overlaps = (a: MarkSpan, b: MarkSpan) =>
  a.trackRunId === b.trackRunId &&
  a.sampleStart < Math.max(b.sampleEnd, b.sampleStart + 1) &&
  b.sampleStart < Math.max(a.sampleEnd, a.sampleStart + 1);

/**
 * The same audio in another recording of the same meeting (ADR 032): a mark
 * made on one recording's line goes to the line written from the other
 * when the source changes, so the user's word stays on one line.
 */
interface LinkedWindow {
  readonly runs: ReadonlySet<number>;
  readonly fromMs: number;
  readonly toMs: number;
}

interface LoadedLink {
  readonly offsetMs: number;
  readonly sharedFromMs: number;
  readonly sharedToMs: number;
  readonly phoneRuns: ReadonlySet<number>;
  readonly macRuns: ReadonlySet<number>;
}

/** Two transcripts cut the same speech a little differently. */
const LINKED_TOLERANCE_MS = 500;
/** A link's clocks may be minutes apart: links are looked for this far around. */
const LINK_MARGIN_MS = 3_600_000;

function loadLinks(db: Database, fromMs: number, toMs: number): LoadedLink[] {
  const runsOf = (column: string) => `(SELECT json_group_array(DISTINCT r.track_run_id)
      FROM episode_regions er JOIN speech_regions r ON r.id = er.speech_region_id
      WHERE er.episode_id = l.${column})`;
  return db
    .statement(
      `SELECT l.offset_ms, l.shared_from_ms, l.shared_to_ms,
         ${runsOf("phone_episode_id")} AS phone_runs, ${runsOf("mac_episode_id")} AS mac_runs
       FROM same_moment_links l
       WHERE l.linked = 1 AND l.shared_from_ms < ? AND l.shared_to_ms > ?`,
    )
    .all(toMs + LINK_MARGIN_MS, fromMs - LINK_MARGIN_MS)
    .map((row) => ({
      offsetMs: int(row, "offset_ms"),
      sharedFromMs: int(row, "shared_from_ms"),
      sharedToMs: int(row, "shared_to_ms"),
      phoneRuns: runSet(str(row, "phone_runs")),
      macRuns: runSet(str(row, "mac_runs")),
    }));
}

function runSet(json: string): Set<number> {
  const parsed: unknown = JSON.parse(json);
  return new Set(Array.isArray(parsed) ? parsed.filter((id) => typeof id === "number") : []);
}

/** Where an item's audio lies in the recordings linked to it, on their clocks. */
function linkedWindows(links: readonly LoadedLink[], spans: readonly MarkSpan[]): LinkedWindow[] {
  const out: LinkedWindow[] = [];
  for (const link of links) {
    for (const span of spans) {
      // The shared time is on the Mac's clock; the offset is Mac − phone.
      if (link.phoneRuns.has(span.trackRunId)) {
        const fromMs = span.wallStartMs + link.offsetMs;
        const toMs = span.wallEndMs + link.offsetMs;
        if (fromMs < link.sharedToMs && toMs > link.sharedFromMs) {
          out.push({ runs: link.macRuns, fromMs, toMs });
        }
      } else if (
        link.macRuns.has(span.trackRunId) &&
        span.wallStartMs < link.sharedToMs &&
        span.wallEndMs > link.sharedFromMs
      ) {
        out.push({
          runs: link.phoneRuns,
          fromMs: span.wallStartMs - link.offsetMs,
          toMs: span.wallEndMs - link.offsetMs,
        });
      }
    }
  }
  return out;
}

const inWindow = (span: MarkSpan, window: LinkedWindow) =>
  window.runs.has(span.trackRunId) &&
  span.wallStartMs < window.toMs + LINKED_TOLERANCE_MS &&
  Math.max(span.wallEndMs, span.wallStartMs + 1) > window.fromMs - LINKED_TOLERANCE_MS;

/** A mark goes to the item of its kind it overlaps whose words are closest, if close enough. */
const MIN_MARK_SIMILARITY = 0.3;

/** Around a range, where marks of its conversations may lie (an episode is at most a few hours). */
const MARK_MARGIN_MS = 2 * 86_400_000;

/**
 * How well a mark fits an item it overlaps: its words' similarity, or, once
 * a deletion emptied the model's words it kept, 1 when the item is the only
 * one of its kind over the mark's audio (0 otherwise: never a guess).
 */
function markScore(mark: JournalMark, itemText: string, overlapping: number): number {
  if (mark.generatedText === "") return overlapping === 1 ? 1 : 0;
  return journalTextSimilarity(mark.generatedText, itemText);
}

function voicesOf(
  db: Database,
  episodeId: number,
  asrRunId: number,
  refs: Readonly<Record<string, string>>,
  cache: Map<number, Map<string, JournalVoice>>,
  known: () => KnownVoices,
): Record<string, JournalVoice> {
  let byLabel = cache.get(asrRunId);
  if (byLabel === undefined) {
    const people = resolveSpeakers(db, asrRunId);
    // Sondine's guesses for the others, read now like the transcript's (ADR 030).
    const matches = voiceMatches(db, asrRunId, known());
    // The sources' « Moi », unless the transcript shows that voice as someone else.
    const base = loadSelfSpeakers(db, [episodeId]).get(episodeId);
    const self =
      shownSelf(db, asrRunId, base, people, matches)?.label === base?.label
        ? (base?.label ?? null)
        : null;
    byLabel = new Map(
      loadRunSpeakers(db, asrRunId).map((speaker) => {
        const person = people.get(speaker.label);
        const isSelf = speaker.label === self || person?.isSelf === true;
        const match = person === undefined && !isSelf ? matches.get(speaker.label) : undefined;
        return [
          speaker.label,
          {
            label: speaker.label,
            name: person?.name ?? null,
            personId: person?.id ?? null,
            self: isSelf,
            ordinal: speaker.ordinal,
            guess:
              match === undefined
                ? null
                : {
                    person: match.person,
                    confidence: match.confidence,
                    recognized: readsAsPerson(match),
                  },
          },
        ];
      }),
    );
    cache.set(asrRunId, byLabel);
  }
  const out: Record<string, JournalVoice> = {};
  for (const [ref, label] of Object.entries(refs)) {
    out[ref] = byLabel.get(label) ?? {
      label,
      name: null,
      personId: null,
      self: false,
      ordinal: null,
      guess: null,
    };
  }
  return out;
}

/**
 * The latest done line the user's Claude said keeps this open commitment
 * (this Mac's answers are kept, not offered), while both
 * sides still read as the model read them (words, sentences, people), the
 * line's journal current and its episode shown, and the user did not say no.
 */
function doneHintOf(db: Database, item: StoredJournalItem): StoredDoneHint | null {
  if (item.itemId === null) return null;
  const rows = db
    .statement(
      `SELECT c.done_id, c.fingerprint FROM journal_done_checks c
       JOIN journal_done d ON d.id = c.done_id
       WHERE c.item_id = ? AND c.verdict = 'same' AND c.by_provider = 1
       ORDER BY d.start_ms DESC`,
    )
    .all(item.itemId);
  if (rows.length === 0) return null;
  const promise = commitmentDoneSide(item);
  for (const row of rows) {
    const line = doneNow(db, int(row, "done_id"));
    if (line === null) continue;
    if (doneFingerprint(promise, doneLineSide(line)) !== str(row, "fingerprint")) continue;
    if (journalDoneDeclined(db, item.itemId, line.doneId)) continue;
    return {
      doneId: line.doneId,
      episodeId: line.episodeId,
      startMs: line.startMs,
      text: line.text,
      citations: line.citations,
    };
  }
  return null;
}

function briefOf(db: Database, row: ItemRow): StoredJournalBrief | null {
  if (row.briefStatus !== "written" && row.briefStatus !== "unsaid") return null;
  return {
    status: row.briefStatus,
    byProvider: row.briefConfig?.endsWith("|provider") === true,
    title: row.briefStatus === "written" ? row.briefTitle : null,
    context: row.briefStatus === "written" ? row.briefContext : null,
    citations: citationsOf(db, row.itemId, "journal_brief_citations"),
  };
}

/** Sentences of current transcripts over a mark's spans: an orphan mark's citations. */
function sentencesOver(db: Database, spans: readonly MarkSpan[]): JournalCitation[] {
  const out = new Map<number, JournalCitation>();
  for (const span of spans) {
    const rows = db
      .statement(
        `SELECT s.id, s.episode_id, s.start_ms, s.end_ms, s.speaker_label, s.text
         FROM segments s JOIN episode_analysis ea
           ON ea.run_id = s.run_id AND ea.episode_id = s.episode_id AND ea.stage = 'asr'
         WHERE s.track_run_id = ? AND s.sample_start < ? AND max(s.sample_end, s.sample_start + 1) > ?
         ORDER BY s.start_ms`,
      )
      .all(span.trackRunId, Math.max(span.sampleEnd, span.sampleStart + 1), span.sampleStart);
    for (const row of rows) {
      out.set(int(row, "id"), {
        segmentId: int(row, "id"),
        episodeId: int(row, "episode_id"),
        startMs: int(row, "start_ms"),
        endMs: int(row, "end_ms"),
        speakerLabel: strOrNull(row, "speaker_label"),
        text: str(row, "text"),
      });
    }
  }
  return [...out.values()];
}

/**
 * The journal's items of episodes that started within `[fromMs, toMs)`, or,
 * with `kind`, of that kind only, in time order, with the user's marks
 * applied: each mark goes to at most one item (its kind, an overlapping
 * citation, the closest words), and a mark whose line the model no longer
 * writes shows on its own with the sentences now over its audio.
 */
export function loadJournalItems(
  db: Database,
  range: JournalRange & { readonly kind?: JournalItemKind },
): StoredJournalItem[] {
  return readJournalItems(db, range).items;
}

/**
 * The marks a commitment said twice, now written once, gathered from its
 * copies (ADR 028, « Un engagement dit deux fois »): done once any copy
 * was, removed only when every one was; its words and date from the
 * user's last word on any of them.
 */
function joinedMark(marks: readonly JournalMark[]): JournalMark {
  const byTime = marks.toSorted((a, b) => a.updatedAtMs - b.updatedAtMs);
  const first = byTime[byTime.length - 1] ?? marks[0];
  if (first === undefined) throw new Error("no mark to join");
  const last = <T>(pick: (mark: JournalMark) => T | null) =>
    byTime.reduce<T | null>((found, mark) => pick(mark) ?? found, null);
  const dated = byTime.filter((mark) => mark.dueEdited).at(-1);
  return {
    ...first,
    // Done once any copy is; removed only when every copy was; else open.
    status: marks.some((mark) => mark.status === "done")
      ? "done"
      : marks.every((mark) => mark.status === "dismissed")
        ? "dismissed"
        : "open",
    text: last((mark) => mark.text),
    due: dated?.due ?? null,
    dueEdited: dated !== undefined,
  };
}

/** `loadJournalItems`, with every mark each item takes (its own first). */
function readJournalItems(
  db: Database,
  range: JournalRange & { readonly kind?: JournalItemKind },
): { items: StoredJournalItem[]; marksOf: Map<number, readonly number[]> } {
  const kind = range.kind ?? null;
  const rows = db
    .statement(
      `SELECT ${itemColumns} FROM journal_items i
       JOIN journal_runs r ON r.id = i.run_id AND r.status = 'published'
       JOIN episodes e ON e.id = i.episode_id
       WHERE e.started_at_ms >= ? AND e.started_at_ms < ? AND (? IS NULL OR i.kind = ?)
         AND ${journalEpisodeSql}
       ORDER BY i.start_ms, i.episode_id, i.seq`,
    )
    .all(range.fromMs, range.toMs, kind, kind)
    .map(itemRow);
  // A conversation may cross midnight: its marks are looked for around the range,
  // and only those standing alone are kept to it.
  const marks = marksBetween(db, range.fromMs - MARK_MARGIN_MS, range.toMs + MARK_MARGIN_MS, kind);
  const spansOf = new Map(rows.map((row) => [row.itemId, itemSpans(db, row.itemId)]));
  const links = loadLinks(db, range.fromMs - MARK_MARGIN_MS, range.toMs + MARK_MARGIN_MS);
  const windowsOf = new Map(
    rows.map((row) => [row.itemId, linkedWindows(links, spansOf.get(row.itemId) ?? [])]),
  );
  // Every (mark, item) pair that may match, closest words first.
  const pairs: { markIndex: number; itemId: number; score: number }[] = [];
  for (const [markIndex, { mark, spans }] of marks.entries()) {
    const over = rows.filter((row) => {
      if (row.kind !== mark.kind) return false;
      const cited = spansOf.get(row.itemId) ?? [];
      const linked = windowsOf.get(row.itemId) ?? [];
      return spans.some(
        (span) =>
          cited.some((other) => overlaps(span, other)) ||
          linked.some((window) => inWindow(span, window)),
      );
    });
    for (const row of over) {
      const score = markScore(mark, row.text, over.length);
      if (score >= MIN_MARK_SIMILARITY) pairs.push({ markIndex, itemId: row.itemId, score });
    }
  }
  pairs.sort((a, b) => b.score - a.score);
  const markOfItem = new Map<number, JournalMark>();
  const usedMarks = new Set<number>();
  for (const pair of pairs) {
    if (usedMarks.has(pair.markIndex) || markOfItem.has(pair.itemId)) continue;
    const entry = marks[pair.markIndex];
    if (entry === undefined) continue;
    usedMarks.add(pair.markIndex);
    markOfItem.set(pair.itemId, entry.mark);
  }
  // A commitment said twice, written once since: the marks its copies took
  // go to it, never on their own (an orphan line) nor lost.
  // A copy was said at another moment: its mark lies over another of the
  // commitment's sentences than its own mark does. Over the same sentence,
  // it is another commitment's (another voice, #87), and keeps to itself.
  const spansOfMark = new Map(marks.map(({ mark, spans }) => [mark.id, spans]));
  const joinedOf = new Map<number, JournalMark[]>();
  for (const [markIndex, { mark, spans }] of marks.entries()) {
    if (usedMarks.has(markIndex) || mark.kind !== "commitment" || mark.generatedText === "") {
      continue;
    }
    const home = rows.find((row) => {
      const own = markOfItem.get(row.itemId);
      if (row.kind !== "commitment" || own === undefined) return false;
      const cited = spansOf.get(row.itemId) ?? [];
      const ownSpans = spansOfMark.get(own.id) ?? [];
      return (
        spans.some((span) => cited.some((other) => overlaps(span, other))) &&
        !spans.some((span) => ownSpans.some((other) => overlaps(span, other))) &&
        sameCommitmentWords(mark.generatedText, row.text)
      );
    });
    if (home === undefined) continue;
    usedMarks.add(markIndex);
    joinedOf.set(home.itemId, [...(joinedOf.get(home.itemId) ?? []), mark]);
  }
  const marksOf = new Map<number, readonly number[]>();
  for (const [itemId, own] of markOfItem) {
    const copies = joinedOf.get(itemId) ?? [];
    marksOf.set(itemId, [own.id, ...copies.map((mark) => mark.id)]);
    if (copies.length > 0) markOfItem.set(itemId, { ...joinedMark([own, ...copies]), id: own.id });
  }
  const voices = new Map<number, Map<string, JournalVoice>>();
  let known: KnownVoices | null = null;
  const references = () => (known ??= knownVoices(db));
  const out: StoredJournalItem[] = rows.map((row) => {
    const mark = markOfItem.get(row.itemId) ?? null;
    return {
      itemId: row.itemId,
      markId: mark?.id ?? null,
      episodeId: row.episodeId,
      kind: row.kind,
      text: mark?.text ?? row.text,
      edited: mark?.text != null,
      status: mark?.status ?? "open",
      whoRef: row.whoRef,
      toRef: row.toRef,
      due: mark?.dueEdited === true ? mark.due : row.due,
      dueText: mark?.dueEdited === true ? null : row.dueText,
      startMs: row.startMs,
      stale: row.stale,
      citations: citationsOf(db, row.itemId),
      voices: voicesOf(db, row.episodeId, row.asrRunId, row.speakerRefs, voices, references),
      language: row.language,
      brief: briefOf(db, row),
      doneHint: null,
    };
  });
  // « Fait ? »: an answer stands only while both sides read as it read them.
  for (const [index, item] of out.entries()) {
    if (item.kind !== "commitment" || item.itemId === null || item.status !== "open") continue;
    if (item.stale) continue;
    const doneHint = doneHintOf(db, item);
    if (doneHint !== null) out[index] = { ...item, doneHint };
  }
  for (const [index, { mark, spans }] of marks.entries()) {
    // A line the user said was wrong, which the model no longer writes, has
    // nothing to show; one left without words has nothing to say.
    const words = mark.text ?? mark.generatedText;
    if (usedMarks.has(index) || mark.status === "dismissed" || words === "") continue;
    const citations = sentencesOver(db, spans);
    const first = citations[0];
    if (first === undefined || first.startMs < range.fromMs || first.startMs >= range.toMs)
      continue;
    out.push({
      itemId: null,
      markId: mark.id,
      episodeId: first.episodeId,
      kind: mark.kind,
      text: words,
      edited: mark.text !== null,
      status: mark.status,
      whoRef: null,
      toRef: null,
      due: mark.dueEdited ? mark.due : null,
      dueText: null,
      startMs: first.startMs,
      stale: false,
      citations,
      voices: {},
      language: null,
      brief: null,
      doneHint: null,
    });
  }
  return {
    items: out.toSorted((a, b) => a.startMs - b.startMs || a.episodeId - b.episodeId),
    marksOf,
  };
}

export type JournalMarkChange =
  | { readonly status: JournalMarkStatus }
  | { readonly text: string | null }
  | { readonly due: string | null };

export type JournalMarkResult =
  | {
      readonly ok: true;
      readonly markId: number | null;
      /** The marks the word touched, before and after it: what ⌘Z puts back (journal-undo.ts). */
      readonly before: JournalMarksState;
      readonly after: JournalMarksState;
      /** The line as the window read it before the word; null for a mark shown on its own. */
      readonly line: StoredJournalItem | null;
    }
  | { readonly ok: false; readonly reason: "item_missing" | "mark_missing" };

/**
 * The user's word on an item or a mark, in one transaction. A first word on
 * an item writes a mark over the audio its sentences cite, keeping the
 * model's text to recognize the line after regeneration. A mark back to the
 * model's line (open, its text and date) is deleted.
 */
/** The range `readJournalItems` reads an item's line in: its episode, its kind. */
const lineRange = (item: Row) => {
  const startedAt = int(item, "started_at_ms");
  return {
    fromMs: startedAt,
    toMs: startedAt + 1,
    kind: oneOfValues(item, "kind", journalItemKinds),
  };
};

/** One item as the window reads it; null once its journal is written again. */
export function loadJournalLine(db: Database, itemId: number): StoredJournalItem | null {
  const item = db
    .statement(
      `SELECT i.kind, e.started_at_ms FROM journal_items i
       JOIN journal_runs r ON r.id = i.run_id AND r.status = 'published'
       JOIN episodes e ON e.id = i.episode_id WHERE i.id = ?`,
    )
    .get(itemId);
  if (item === undefined) return null;
  return readJournalItems(db, lineRange(item)).items.find((line) => line.itemId === itemId) ?? null;
}

export function setJournalMark(
  db: Database,
  target: { readonly itemId: number | null; readonly markId: number | null },
  change: JournalMarkChange,
  nowMs: number,
): JournalMarkResult {
  return transaction(db, (): JournalMarkResult => {
    const item =
      target.itemId === null
        ? undefined
        : db
            .statement(
              `SELECT i.kind, i.text, e.started_at_ms, e.ended_at_ms FROM journal_items i
               JOIN journal_runs r ON r.id = i.run_id AND r.status = 'published'
               JOIN episodes e ON e.id = i.episode_id WHERE i.id = ?`,
            )
            .get(target.itemId);
    const spans = target.itemId === null ? [] : itemSpans(db, target.itemId);
    if (target.itemId !== null && (item === undefined || spans.length === 0)) {
      return { ok: false, reason: "item_missing" };
    }
    /** The marks of this item's kind over its audio, the closest words first. */
    const marksOver = (kind: string, text: string): JournalMark[] => {
      const found = new Map<number, JournalMark>();
      for (const span of spans) {
        const rows = db
          .statement(
            `SELECT DISTINCT m.id, m.kind, m.status, m.text, m.due, m.due_edited, m.generated_text, m.updated_at_ms
             FROM journal_marks m JOIN journal_mark_spans s ON s.mark_id = m.id
             WHERE m.kind = ? AND s.track_run_id = ? AND s.sample_start < ?
               AND max(s.sample_end, s.sample_start + 1) > ?`,
          )
          .all(
            kind,
            span.trackRunId,
            Math.max(span.sampleEnd, span.sampleStart + 1),
            span.sampleStart,
          );
        for (const row of rows) found.set(int(row, "id"), markOf(row));
      }
      // The same words written from the other recording of the meeting (ADR 032).
      const walls = spans.flatMap((span) => [span.wallStartMs, span.wallEndMs]);
      const links = walls.length === 0 ? [] : loadLinks(db, Math.min(...walls), Math.max(...walls));
      for (const window of linkedWindows(links, spans)) {
        const rows = db
          .statement(
            `SELECT DISTINCT m.id, m.kind, m.status, m.text, m.due, m.due_edited, m.generated_text, m.updated_at_ms
             FROM journal_marks m JOIN journal_mark_spans s ON s.mark_id = m.id
             WHERE m.kind = ? AND s.track_run_id IN (SELECT value FROM json_each(?))
               AND s.wall_start_ms < ? AND max(s.wall_end_ms, s.wall_start_ms + 1) > ?`,
          )
          .all(
            kind,
            JSON.stringify([...window.runs]),
            window.toMs + LINKED_TOLERANCE_MS,
            window.fromMs - LINKED_TOLERANCE_MS,
          );
        for (const row of rows) found.set(int(row, "id"), markOf(row));
      }
      return [...found.values()].toSorted(
        (a, b) =>
          journalTextSimilarity(b.generatedText, text) -
          journalTextSimilarity(a.generatedText, text),
      );
    };
    let markId = target.markId;
    let created = false;
    const line =
      item === undefined
        ? null
        : (readJournalItems(db, lineRange(item)).items.find(
            (shown) => shown.itemId === target.itemId,
          ) ?? null);
    if (markId !== null) {
      const mark = db.statement("SELECT kind FROM journal_marks WHERE id = ?").get(markId);
      if (mark === undefined) return { ok: false, reason: "mark_missing" };
      // The window's line and its mark must still go together: a line
      // written again since may have taken the mark to another.
      if (
        item !== undefined &&
        !marksOver(str(item, "kind"), str(item, "text")).some((other) => other.id === markId)
      ) {
        return { ok: false, reason: "item_missing" };
      }
    } else {
      if (item === undefined) return { ok: false, reason: "item_missing" };
      // A second word on a line (another window, a quick second click) goes
      // to the mark the line shows, as reading gives it. Never to another
      // line's mark over the same audio: a near line of the same conversation
      // keeps its own, and this one would never change.
      const shown = line;
      if (shown?.markId !== null && shown?.markId !== undefined) {
        markId = shown.markId;
      } else {
        created = true;
        markId = Number(
          db
            .statement(
              `INSERT INTO journal_marks (kind, status, generated_text, source_start_ms,
                 source_end_ms, created_at_ms, updated_at_ms)
               VALUES (?, 'open', ?, ?, ?, ?, ?)`,
            )
            .run(
              str(item, "kind"),
              str(item, "text"),
              int(item, "started_at_ms"),
              intOrNull(item, "ended_at_ms") ?? nowMs,
              nowMs,
              nowMs,
            ).lastInsertRowid,
        );
        const insertSpan = db.statement(
          `INSERT OR IGNORE INTO journal_mark_spans (mark_id, track_run_id, sample_start,
             sample_end, wall_start_ms, wall_end_ms) VALUES (?, ?, ?, ?, ?, ?)`,
        );
        for (const span of spans) {
          insertSpan.run(
            markId,
            span.trackRunId,
            span.sampleStart,
            span.sampleEnd,
            span.wallStartMs,
            span.wallEndMs,
          );
        }
      }
    }
    // The marks of a commitment said twice take the word together.
    const copies =
      item === undefined || target.itemId === null
        ? []
        : (readJournalItems(db, lineRange(item)).marksOf.get(target.itemId) ?? []).filter(
            (id) => id !== markId,
          );
    const touched = [markId, ...copies];
    const before = captureJournalMarks(
      db,
      touched.filter((id) => !(created && id === markId)),
    );
    const deleteIfBack = db.statement(
      `DELETE FROM journal_marks WHERE id = ? AND status = 'open' AND text IS NULL
         AND due_edited = 0`,
    );
    let deleted = 0;
    for (const id of [markId, ...copies]) {
      if ("status" in change) {
        db.statement("UPDATE journal_marks SET status = ?, updated_at_ms = ? WHERE id = ?").run(
          change.status,
          nowMs,
          id,
        );
      } else if ("text" in change) {
        db.statement("UPDATE journal_marks SET text = ?, updated_at_ms = ? WHERE id = ?").run(
          change.text,
          nowMs,
          id,
        );
      } else {
        db.statement(
          "UPDATE journal_marks SET due = ?, due_edited = 1, updated_at_ms = ? WHERE id = ?",
        ).run(change.due, nowMs, id);
      }
      const gone = Number(deleteIfBack.run(id).changes) > 0;
      if (id === markId && gone) deleted = 1;
    }
    const after = captureJournalMarks(db, touched);
    return {
      ok: true,
      markId: deleted > 0 ? null : markId,
      before: { ids: after.ids, marks: before.marks },
      after,
      line,
    };
  });
}
