import type { Database } from "./database";
import { str } from "./rows";

// The journal's settings (ADR 028): whether Sondine writes it, and in which
// language its next lines are written (the window's). Who writes it is no
// longer the journal's own choice: the user's Claude when they turned on the
// discussion with it (Settings ▸ Agents, ADR 027, amended 2026-12-03), this
// Mac otherwise.

export type JournalLanguageSetting = "fr" | "en";

/** Who writes the journal's text: this Mac, or the user's Claude (chosen in Agents). */
export type JournalWriter = "device" | "claude";

export interface JournalSettingsRow {
  readonly enabled: boolean;
  readonly language: JournalLanguageSetting;
  /**
   * The user had chosen their Claude for the journal alone, before that
   * choice moved to Agents: the Journal page says so once.
   */
  readonly writerMoved: boolean;
  /**
   * The user had chosen their Claude for the journal alone (`writer` in
   * these settings, until 2026-12-03), after a dialog saying its text
   * leaves: that yes still holds for the journal by Claude.
   */
  readonly claudeBefore: boolean;
}

const KEY = "journal.settings";
const DEFAULTS: JournalSettingsRow = {
  enabled: true,
  language: "fr",
  writerMoved: false,
  claudeBefore: false,
};

export function journalSettings(db: Database): JournalSettingsRow {
  const row = db.statement("SELECT value FROM settings WHERE key = ?").get(KEY);
  if (row === undefined) return DEFAULTS;
  const value: unknown = JSON.parse(str(row, "value"));
  if (typeof value !== "object" || value === null) return DEFAULTS;
  const enabled = "enabled" in value ? value.enabled : undefined;
  const language = "language" in value ? value.language : undefined;
  // The choice the journal had before Agents held it (ADR 028, until 2026-12-03).
  const writer = "writer" in value ? value.writer : undefined;
  const moved = "writerMoved" in value ? value.writerMoved : undefined;
  const before = "claudeBefore" in value ? value.claudeBefore : undefined;
  // Both sent the journal's text to Claude: its writing, or its check.
  const chose = writer === "claude" || writer === "device-checked";
  return {
    enabled: enabled !== false,
    language: language === "en" ? "en" : "fr",
    writerMoved: typeof moved === "boolean" ? moved : chose,
    claudeBefore: typeof before === "boolean" ? before : chose,
  };
}

export function setJournalSettings(
  db: Database,
  change: Partial<JournalSettingsRow>,
  nowMs: number,
): JournalSettingsRow {
  const next = { ...journalSettings(db), ...change };
  db.statement(
    `INSERT INTO settings (key, value, updated_at_ms) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at_ms = excluded.updated_at_ms`,
  ).run(KEY, JSON.stringify(next), nowMs);
  return next;
}
