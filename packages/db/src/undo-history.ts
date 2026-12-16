import { annotationFilmUpAtMs } from "./annotations";
import { transaction, type Database } from "./database";
import type { StoredJournalItem } from "./journal";
import {
  captureUndo,
  restoreUndo,
  widenSnapshot,
  type UndoRefusal,
  type UndoScope,
  type UndoSnapshot,
} from "./undo";

// The window's ⌘Z history, held by core in memory (undo.ts): the edits the
// user made in this session, newest last, and those undone since, ready for
// ⇧⌘Z. A new edit drops what could be redone; a deletion forgets everything,
// since captures hold transcript text and an id may come back as another
// episode or person. Ending an ongoing episode (ADR 044) is no capture, since
// speech goes on arriving: it is kept as how to take it back and redo it.
// ⌘Z never undoes unseen: an edit made a while ago, somewhere the window no
// longer shows, is named first, and a second ⌘Z undoes it.

export type UndoAction =
  | "split"
  | "merge"
  | "kind"
  | "text"
  | "name"
  | "refusal"
  | "people-merge"
  | "profile"
  | "context"
  | "voice-merge"
  | "end"
  // The user's word in the journal (ADR 028): a commitment checked or
  // unchecked, removed, its words or its date changed, a line removed, a
  // « Non » to a « Fait ? ».
  | "commitment-done"
  | "commitment-open"
  | "commitment-dismiss"
  | "line-dismiss"
  | "journal-text"
  | "journal-due"
  | "done-decline";

/** Where an edit was made: the notice names it, and ⌘Z elsewhere asks first. */
export interface UndoWhere {
  readonly episodeIds: readonly number[];
  readonly personIds: readonly number[];
  /** A word in the journal: on screen wherever the journal's lines are. */
  readonly journal: boolean;
  /** The journal line or commitment, as the window read it before the word; `others` more took it too. */
  readonly line: StoredJournalItem | null;
  readonly others: number;
}

/** What the window shows: an edit made there is in sight. */
export interface UndoSight {
  readonly episodeIds: readonly number[];
  readonly personIds: readonly number[];
  /** The journal, Today or the commitments: every journal line is in sight. */
  readonly journal: boolean;
}

export type UndoStep =
  | { readonly outcome: "nothing" }
  | {
      readonly outcome: "undone" | "redone";
      readonly action: UndoAction;
      /** The step's id, as `record` gave it: its notice closes. */
      readonly step: number;
      /** Episodes this step took away: a window showing one opens a `kept` one. */
      readonly removed: readonly number[];
      readonly kept: readonly number[];
      /** People this step took away (a merge redone): a page showing one opens a `keptPeople` one. */
      readonly removedPeople: readonly number[];
      readonly keptPeople: readonly number[];
      readonly where: UndoWhere;
    }
  | {
      readonly outcome: "refused";
      readonly action: UndoAction;
      readonly step: number;
      readonly reason: UndoRefusal;
    }
  /**
   * The next step was made out of sight, a while ago: nothing was done, the
   * window says what and where, and a second ⌘Z without a sight does it.
   */
  | {
      readonly outcome: "elsewhere";
      readonly action: UndoAction;
      /** Undone by a second ⌘Z naming it: never another step that came on top meanwhile. */
      readonly step: number;
      readonly where: UndoWhere;
    };

/** What a step of an operation did. */
export type OperationStep =
  | { readonly ok: true; readonly removed: readonly number[]; readonly kept: readonly number[] }
  | { readonly ok: false; readonly reason: UndoRefusal };

/** An edit undone and redone by doing, not by restoring a capture. */
export interface UndoOperation {
  readonly action: UndoAction;
  readonly where: UndoWhere;
  undo(nowMs: number): OperationStep;
  redo(nowMs: number): OperationStep;
}

interface Capture {
  readonly action: UndoAction;
  readonly before: UndoSnapshot;
  readonly after: UndoSnapshot;
}

/** An edit kept, with its id (for a notice's « Annuler ») and when it was last done or undone. */
interface Entry {
  readonly id: number;
  readonly atMs: number;
  readonly edit: Capture | UndoOperation;
}

/** Edits kept for ⌘Z. */
export const UNDO_LIMIT = 50;

/**
 * An edit this recent is in sight wherever the window is: it was just made,
 * the user still has it in mind (a tick on Today, then a glance elsewhere).
 */
export const UNDO_RECENT_MS = 60_000;

const whereOf = (edit: Capture | UndoOperation): UndoWhere =>
  "undo" in edit
    ? edit.where
    : {
        episodeIds: edit.before.scope.episodeIds,
        personIds: edit.before.scope.personIds,
        journal: false,
        line: null,
        others: 0,
      };

const meets = (a: readonly number[], b: readonly number[]) => a.some((id) => b.includes(id));

/** Whether ⌘Z on this entry, from what the window shows, undoes what the user sees or just did. */
function inSight(entry: Entry, sight: UndoSight, nowMs: number): boolean {
  if (nowMs - entry.atMs <= UNDO_RECENT_MS) return true;
  const where = whereOf(entry.edit);
  if (where.journal && sight.journal) return true;
  return meets(where.episodeIds, sight.episodeIds) || meets(where.personIds, sight.personIds);
}

export class UndoHistory {
  readonly #db: Database;
  readonly #onRelease: () => void;
  readonly #now: () => number;
  #undos: Entry[] = [];
  #redos: Entry[] = [];
  #nextId = 1;

  /**
   * `onRelease` runs whenever steps leave the history (the limit, a new edit
   * dropping what could be redone, a refused step, `clear`): a context file
   * only a step held may go then (ADR 024).
   */
  constructor(
    db: Database,
    options: { readonly onRelease?: () => void; readonly now?: () => number } = {},
  ) {
    this.#db = db;
    this.#onRelease = options.onRelease ?? (() => {});
    this.#now = options.now ?? Date.now;
  }

  /** The context files (SHA-256) the steps could bring back. */
  heldFiles(): Set<string> {
    const held = new Set<string>();
    for (const { edit } of [...this.#undos, ...this.#redos]) {
      if ("undo" in edit) continue;
      for (const snapshot of [edit.before, edit.after]) {
        for (const item of snapshot.context)
          if (item.fileSha256 !== null) held.add(item.fileSha256);
      }
      // A card this step removed (ADR 065): its files, until its film's time is up.
      const after = new Set(edit.after.context.map((item) => item.id));
      const before = new Set(edit.before.context.map((item) => item.id));
      for (const [snapshot, other] of [
        [edit.before, after],
        [edit.after, before],
      ] as const) {
        for (const item of snapshot.context) {
          const row = snapshot.annotations.get(item.id);
          if (row === undefined || other.has(item.id)) continue;
          const up =
            this.#now() >=
            annotationFilmUpAtMs({
              createdAtMs: item.createdAtMs,
              startUs: row.startUs,
              endUs: row.endUs,
            });
          for (const file of row.files) if (!(up && file.role === "film")) held.add(file.sha256);
        }
      }
    }
    return held;
  }

  /**
   * Runs one edit and keeps it for ⌘Z. `scope` is what it may change;
   * `created` names what it made (a split's episode, a new person). An edit
   * that changed nothing (refused, or a no-op) is not kept.
   */
  track<T>(
    action: UndoAction,
    scope: UndoScope,
    edit: () => T,
    created?: (result: T) => {
      readonly episodeIds?: readonly number[];
      readonly personIds?: readonly number[];
    },
  ): T {
    const db = this.#db;
    return transaction(db, () => {
      const start = captureUndo(db, scope);
      const result = edit();
      const made = created?.(result) ?? {};
      const before = widenSnapshot(start, {
        episodeIds: made.episodeIds ?? [],
        personIds: made.personIds ?? [],
      });
      const after = captureUndo(db, before.scope, start.window);
      if (after.print !== before.print) {
        this.record({ action, before, after });
      }
      return result;
    });
  }

  /** Keeps an edit made outside `track`; its id undoes it from its notice. */
  record(edit: Capture | UndoOperation): number {
    const id = this.#nextId++;
    this.#undos.push({ id, atMs: this.#now(), edit });
    const dropped = this.#redos.length > 0 || this.#undos.length > UNDO_LIMIT;
    if (this.#undos.length > UNDO_LIMIT) this.#undos.shift();
    this.#redos = [];
    if (dropped) this.#onRelease();
    return id;
  }

  #run(entry: Entry, way: "undo" | "redo", nowMs: number): UndoStep {
    const { edit } = entry;
    const { action } = edit;
    const where = whereOf(edit);
    const outcome = way === "undo" ? "undone" : "redone";
    const done = (next: Capture | UndoOperation) =>
      (way === "undo" ? this.#redos : this.#undos).push({ id: entry.id, atMs: nowMs, edit: next });
    if ("undo" in edit) {
      const step = edit[way](nowMs);
      if (!step.ok) {
        this.#onRelease();
        return { outcome: "refused", action, step: entry.id, reason: step.reason };
      }
      done(edit);
      const { removed, kept } = step;
      return {
        outcome,
        action,
        step: entry.id,
        removed,
        kept,
        removedPeople: [],
        keptPeople: [],
        where,
      };
    }
    const restored = restoreUndo(this.#db, {
      target: way === "undo" ? edit.before : edit.after,
      expected: way === "undo" ? edit.after.print : edit.before.print,
      nowMs,
    });
    if (!restored.ok) {
      this.#onRelease();
      return { outcome: "refused", action, step: entry.id, reason: restored.reason };
    }
    done(
      way === "undo"
        ? { ...edit, before: restored.snapshot }
        : { ...edit, after: restored.snapshot },
    );
    return {
      outcome,
      action,
      step: entry.id,
      removed: restored.removed,
      kept: restored.kept,
      removedPeople: restored.removedPeople,
      keptPeople: restored.keptPeople,
      where,
    };
  }

  /**
   * ⌘Z. `step`: that edit, wherever it is in the history (its notice's
   * « Annuler »; it checks its own state, so the order does not matter).
   * `sight`: what the window shows; the last edit, made out of it a while
   * ago, is only named (`elsewhere`), never undone unseen.
   */
  undo(
    nowMs: number,
    options: { readonly step?: number; readonly sight?: UndoSight } = {},
  ): UndoStep {
    if (options.step !== undefined) return this.#named(this.#undos, "undo", nowMs, options.step);
    return this.#next(this.#undos, "undo", nowMs, options.sight);
  }

  /** ⇧⌘Z, with the same sight as ⌘Z; `step`: that one, once it was named elsewhere. */
  redo(
    nowMs: number,
    options: { readonly step?: number; readonly sight?: UndoSight } = {},
  ): UndoStep {
    if (options.step !== undefined) return this.#named(this.#redos, "redo", nowMs, options.step);
    return this.#next(this.#redos, "redo", nowMs, options.sight);
  }

  /** One step by its id, wherever it is in its stack; nothing once it left it. */
  #named(stack: Entry[], way: "undo" | "redo", nowMs: number, step: number): UndoStep {
    const index = stack.findIndex((entry) => entry.id === step);
    const [entry] = index === -1 ? [] : stack.splice(index, 1);
    return entry === undefined ? { outcome: "nothing" } : this.#run(entry, way, nowMs);
  }

  #next(
    stack: Entry[],
    way: "undo" | "redo",
    nowMs: number,
    sight: UndoSight | undefined,
  ): UndoStep {
    const entry = stack.at(-1);
    if (entry === undefined) return { outcome: "nothing" };
    if (sight !== undefined && !inSight(entry, sight, nowMs)) {
      return {
        outcome: "elsewhere",
        action: entry.edit.action,
        step: entry.id,
        where: whereOf(entry.edit),
      };
    }
    stack.pop();
    return this.#run(entry, way, nowMs);
  }

  /** Forgets every edit, after a deletion. */
  clear(): void {
    const had = this.#undos.length + this.#redos.length > 0;
    this.#undos = [];
    this.#redos = [];
    if (had) this.#onRelease();
  }
}
