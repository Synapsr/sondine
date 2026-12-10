import { transaction, type Database } from "./database";
import { int, str, strOrNull, type Row } from "./rows";

// ⌘Z on the user's word in the journal (ADR 017, ADR 028): a mark, or a « Non »
// to a « Fait ? », is captured whole (its row and the audio it is anchored to)
// before and after the word, and put back only while it still reads exactly as
// the word left it. Marks are tied to audio, never to journal items, so a line
// written again since keeps its mark and the step still applies.

interface SpanRow {
  readonly trackRunId: number;
  readonly sampleStart: number;
  readonly sampleEnd: number;
  readonly wallStartMs: number;
  readonly wallEndMs: number;
}

interface MarkRow {
  readonly id: number;
  readonly kind: string;
  readonly status: string;
  readonly text: string | null;
  readonly due: string | null;
  readonly dueEdited: number;
  readonly generatedText: string;
  readonly sourceStartMs: number;
  readonly sourceEndMs: number;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
  readonly spans: readonly SpanRow[];
}

/** Some marks as they stand; a mark that does not exist is absent. */
export interface JournalMarksState {
  readonly ids: readonly number[];
  readonly marks: readonly MarkRow[];
}

const spanOf = (row: Row): SpanRow => ({
  trackRunId: int(row, "track_run_id"),
  sampleStart: int(row, "sample_start"),
  sampleEnd: int(row, "sample_end"),
  wallStartMs: int(row, "wall_start_ms"),
  wallEndMs: int(row, "wall_end_ms"),
});

/**
 * Whether a span's audio was deleted (its run, or a tombstone over it, with
 * the triggers' rules): a word anchored there cannot come back.
 */
function forgotten(db: Database, span: SpanRow): boolean {
  if (db.statement("SELECT 1 FROM track_runs WHERE id = ?").get(span.trackRunId) === undefined)
    return true;
  return (
    db
      .statement(
        `SELECT 1 FROM deleted_ranges d
         WHERE (d.scope = 'track_run' AND d.track_run_id = ?
                AND ? < d.sample_end AND max(?, ? + 1) > d.sample_start)
            OR (d.scope = 'all' AND ? < d.wall_end_ms AND max(?, ? + 1) > d.wall_start_ms
                AND NOT EXISTS (SELECT 1 FROM track_runs t
                                WHERE t.id = ? AND t.source_kind = 'phone'))
         LIMIT 1`,
      )
      .get(
        span.trackRunId,
        span.sampleStart,
        span.sampleEnd,
        span.sampleStart,
        span.wallStartMs,
        span.wallEndMs,
        span.wallStartMs,
        span.trackRunId,
      ) !== undefined
  );
}

export function captureJournalMarks(db: Database, ids: readonly number[]): JournalMarksState {
  const marks: MarkRow[] = [];
  for (const id of [...new Set(ids)].toSorted((a, b) => a - b)) {
    const row = db.statement("SELECT * FROM journal_marks WHERE id = ?").get(id);
    if (row === undefined) continue;
    const spans = db
      .statement(
        `SELECT track_run_id, sample_start, sample_end, wall_start_ms, wall_end_ms
         FROM journal_mark_spans WHERE mark_id = ? ORDER BY track_run_id, sample_start`,
      )
      .all(id)
      .map(spanOf);
    marks.push({
      id,
      kind: str(row, "kind"),
      status: str(row, "status"),
      text: strOrNull(row, "text"),
      due: strOrNull(row, "due"),
      dueEdited: int(row, "due_edited"),
      generatedText: str(row, "generated_text"),
      sourceStartMs: int(row, "source_start_ms"),
      sourceEndMs: int(row, "source_end_ms"),
      createdAtMs: int(row, "created_at_ms"),
      updatedAtMs: int(row, "updated_at_ms"),
      spans,
    });
  }
  return { ids: [...new Set(ids)].toSorted((a, b) => a - b), marks };
}

/**
 * Puts `target` back over the same marks, only while they read exactly as
 * `expected` (nothing changed them since, no deletion took them away).
 */
export function restoreJournalMarks(
  db: Database,
  target: JournalMarksState,
  expected: JournalMarksState,
): boolean {
  return transaction(db, () => {
    const now = captureJournalMarks(db, expected.ids);
    if (JSON.stringify(now) !== JSON.stringify(expected)) return false;
    // Audio deleted since cannot carry a mark again.
    if (target.marks.some((mark) => mark.spans.some((span) => forgotten(db, span)))) return false;
    const remove = db.statement("DELETE FROM journal_marks WHERE id = ?");
    for (const id of expected.ids) remove.run(id);
    const insert = db.statement(
      `INSERT INTO journal_marks (id, kind, status, text, due, due_edited, generated_text,
         source_start_ms, source_end_ms, created_at_ms, updated_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertSpan = db.statement(
      `INSERT INTO journal_mark_spans (mark_id, track_run_id, sample_start, sample_end,
         wall_start_ms, wall_end_ms) VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const mark of target.marks) {
      insert.run(
        mark.id,
        mark.kind,
        mark.status,
        mark.text,
        mark.due,
        mark.dueEdited,
        mark.generatedText,
        mark.sourceStartMs,
        mark.sourceEndMs,
        mark.createdAtMs,
        mark.updatedAtMs,
      );
      for (const span of mark.spans) {
        insertSpan.run(
          mark.id,
          span.trackRunId,
          span.sampleStart,
          span.sampleEnd,
          span.wallStartMs,
          span.wallEndMs,
        );
      }
    }
    return true;
  });
}

/** A « Non » to a « Fait ? », whole: the row and both sides' audio. */
export interface JournalDeclineState {
  readonly id: number;
  readonly createdAtMs: number;
  readonly spans: readonly (SpanRow & { readonly side: string })[];
}

export function captureJournalDecline(db: Database, id: number): JournalDeclineState | null {
  const row = db.statement("SELECT created_at_ms FROM journal_done_declines WHERE id = ?").get(id);
  if (row === undefined) return null;
  const spans = db
    .statement(
      `SELECT side, track_run_id, sample_start, sample_end, wall_start_ms, wall_end_ms
       FROM journal_done_decline_spans WHERE decline_id = ?
       ORDER BY side, track_run_id, sample_start`,
    )
    .all(id)
    .map((span) => ({ side: str(span, "side"), ...spanOf(span) }));
  return { id, createdAtMs: int(row, "created_at_ms"), spans };
}

/** ⌘Z on a « Non »: it goes, while it is still there as it was said. */
export function removeJournalDecline(db: Database, expected: JournalDeclineState): boolean {
  return transaction(db, () => {
    const now = captureJournalDecline(db, expected.id);
    if (JSON.stringify(now) !== JSON.stringify(expected)) return false;
    db.statement("DELETE FROM journal_done_declines WHERE id = ?").run(expected.id);
    return true;
  });
}

/** ⇧⌘Z on a « Non »: it comes back, while its audio is still there. */
export function putJournalDecline(db: Database, state: JournalDeclineState): boolean {
  return transaction(db, () => {
    if (captureJournalDecline(db, state.id) !== null) return false;
    if (state.spans.some((span) => forgotten(db, span))) return false;
    db.statement("INSERT INTO journal_done_declines (id, created_at_ms) VALUES (?, ?)").run(
      state.id,
      state.createdAtMs,
    );
    const insert = db.statement(
      `INSERT INTO journal_done_decline_spans (decline_id, side, track_run_id, sample_start,
         sample_end, wall_start_ms, wall_end_ms) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const span of state.spans) {
      insert.run(
        state.id,
        span.side,
        span.trackRunId,
        span.sampleStart,
        span.sampleEnd,
        span.wallStartMs,
        span.wallEndMs,
      );
    }
    return true;
  });
}
