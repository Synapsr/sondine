import type { Database } from "./database";
import { str } from "./rows";

// The user's shortcuts (Settings ▸ Raccourcis): the actions they bound to
// other keys, or unbound. One row, so the window and main read one source
// that survives updates and goes with a backup. Core checks each binding
// before it comes here (`shortcuts.set`); here only its shape: action ids
// and bindings as short strings, a binding null when the action is unbound.

const KEY = "shortcuts";
/** More than every action the registry knows: a row bigger than this is not ours. */
const MAX_ENTRIES = 64;
const MAX_LENGTH = 64;

export type ShortcutOverridesRow = Readonly<Record<string, string | null>>;

/** Keeps only well-formed entries; anything else reads as no change. */
export function parseShortcutOverrides(value: unknown): ShortcutOverridesRow {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const entries = Object.entries(value)
    .filter(
      ([id, binding]) =>
        id.length > 0 &&
        id.length <= MAX_LENGTH &&
        (binding === null || (typeof binding === "string" && binding.length <= MAX_LENGTH)),
    )
    .slice(0, MAX_ENTRIES);
  return Object.fromEntries(entries);
}

export function shortcutOverrides(db: Database): ShortcutOverridesRow {
  const row = db.statement("SELECT value FROM settings WHERE key = ?").get(KEY);
  if (row === undefined) return {};
  try {
    return parseShortcutOverrides(JSON.parse(str(row, "value")));
  } catch {
    return {};
  }
}

export function setShortcutOverrides(
  db: Database,
  overrides: ShortcutOverridesRow,
  nowMs: number,
): ShortcutOverridesRow {
  const next = parseShortcutOverrides(overrides);
  db.statement(
    `INSERT INTO settings (key, value, updated_at_ms) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at_ms = excluded.updated_at_ms`,
  ).run(KEY, JSON.stringify(next), nowMs);
  return next;
}
