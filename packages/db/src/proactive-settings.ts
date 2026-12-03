import type { Database } from "./database";
import { str } from "./rows";

// The agent that speaks first (ADR 027, amended 2026-12-03): whether the user
// wants it, whether a macOS notification says so, and the day's note. A note
// is a day, two times and three counts, never text nor a commitment's id: its
// cards are the commitments as they are when it is read.

export interface ProactiveCounts {
  readonly today: number;
  readonly overdue: number;
  readonly waiting: number;
}

export interface ProactiveNoteRow {
  readonly day: string;
  readonly postedAtMs: number;
  readonly readAtMs: number | null;
  /** How many cards it had when posted, for the notification: numbers, no text. */
  readonly counts: ProactiveCounts;
}

export interface ProactiveRow {
  readonly enabled: boolean;
  readonly notify: boolean;
  /** The last day it looked, note or not: one look a day. */
  readonly checkedDay: string | null;
  readonly note: ProactiveNoteRow | null;
}

const KEY = "chat.proactive";
const DEFAULTS: ProactiveRow = { enabled: false, notify: false, checkedDay: null, note: null };
const DAY = /^\d{4}-\d{2}-\d{2}$/u;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const countOf = (value: unknown): number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;

function noteOf(value: unknown): ProactiveNoteRow | null {
  if (!isRecord(value)) return null;
  const { day, postedAtMs, readAtMs, counts } = value;
  if (typeof day !== "string" || !DAY.test(day) || typeof postedAtMs !== "number") return null;
  const known = isRecord(counts) ? counts : {};
  return {
    day,
    postedAtMs,
    readAtMs: typeof readAtMs === "number" ? readAtMs : null,
    counts: {
      today: countOf(known["today"]),
      overdue: countOf(known["overdue"]),
      waiting: countOf(known["waiting"]),
    },
  };
}

export function proactiveSettings(db: Database): ProactiveRow {
  const row = db.statement("SELECT value FROM settings WHERE key = ?").get(KEY);
  if (row === undefined) return DEFAULTS;
  const value: unknown = JSON.parse(str(row, "value"));
  if (!isRecord(value)) return DEFAULTS;
  return {
    enabled: value["enabled"] === true,
    notify: value["notify"] === true,
    checkedDay:
      typeof value["checkedDay"] === "string" && DAY.test(value["checkedDay"])
        ? value["checkedDay"]
        : null,
    note: noteOf(value["note"]),
  };
}

export function setProactiveSettings(
  db: Database,
  change: Partial<ProactiveRow>,
  nowMs: number,
): ProactiveRow {
  const next = { ...proactiveSettings(db), ...change };
  db.statement(
    `INSERT INTO settings (key, value, updated_at_ms) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at_ms = excluded.updated_at_ms`,
  ).run(KEY, JSON.stringify(next), nowMs);
  return next;
}
