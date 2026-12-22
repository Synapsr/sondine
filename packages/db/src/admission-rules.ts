import type { Database } from "./database";
import { str } from "./rows";

// What automatic transcription waits for (ADR 016 admission), as the user
// set it in the "why it waits" panel: power, two minutes of idle, and memory
// at normal pressure. Heat always counts. Only what the user chose is kept:
// a condition never touched follows its engine (`resolveWaitFor`), so DiCoW
// starts while the Mac is in use and Nemotron waits for idle (ADR 067).

export interface WaitFor {
  readonly power: boolean;
  readonly idle: boolean;
  /** Off: automatic jobs load at warn pressure, as a request does (never at critical). */
  readonly memory: boolean;
}

/** The conditions the user set; one left out follows the engine. */
export type WaitForChoices = Partial<WaitFor>;

export const WAIT_FOR_ALL: WaitFor = { power: true, idle: true, memory: true };

/**
 * What an engine light enough to run while the Mac is in use waits for when
 * the user chose nothing: power, neither idle nor normal pressure.
 */
export const WAIT_FOR_IN_USE: WaitFor = { power: true, idle: false, memory: false };

const KEY = "analysis.waitFor";
/** Since 0.28 the row holds only what the user set, under this version. */
const VERSION = 2;

const CONDITIONS = ["power", "idle", "memory"] as const;

export function waitForChoices(db: Database): WaitForChoices {
  const row = db.statement("SELECT value FROM settings WHERE key = ?").get(KEY);
  if (row === undefined) return {};
  const value: unknown = JSON.parse(str(row, "value"));
  const stored =
    typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const explicit = stored["v"] === VERSION;
  const choices: { -readonly [K in keyof WaitFor]?: boolean } = {};
  for (const condition of CONDITIONS) {
    const wait = stored[condition];
    if (typeof wait !== "boolean") continue;
    // Before 0.28 every switch was written at each change, so a `true` there
    // cannot be told from the default it equals: only a `false` was chosen.
    if (explicit || !wait) choices[condition] = wait;
  }
  return choices;
}

/** What automatic jobs wait for on an engine: the user's choices over its defaults. */
export function resolveWaitFor(choices: WaitForChoices, defaults: WaitFor): WaitFor {
  return {
    power: choices.power ?? defaults.power,
    idle: choices.idle ?? defaults.idle,
    memory: choices.memory ?? defaults.memory,
  };
}

/** What an engine that waits for idle waits for: `resolveWaitFor` on `WAIT_FOR_ALL`. */
export function waitFor(db: Database): WaitFor {
  return resolveWaitFor(waitForChoices(db), WAIT_FOR_ALL);
}

export function setWaitFor(
  db: Database,
  condition: keyof WaitFor,
  wait: boolean,
  nowMs: number,
): WaitForChoices {
  const next = { ...waitForChoices(db), [condition]: wait };
  db.statement(
    `INSERT INTO settings (key, value, updated_at_ms) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at_ms = excluded.updated_at_ms`,
  ).run(KEY, JSON.stringify({ v: VERSION, ...next }), nowMs);
  return next;
}
