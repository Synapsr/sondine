import type { Database } from "./database";
import { str } from "./rows";

// Settings ▸ « Dictée » (ADR 056): Sondine's own dictation, off by default.
// One JSON value under `dictation.self`; what it cannot read is the default.

export const DICTATION_MODIFIERS = ["command", "option", "control", "shift"] as const;
export type DictationModifier = (typeof DICTATION_MODIFIERS)[number];

export const DICTATION_KEYS = [
  "fn",
  "left-option",
  "right-option",
  "right-command",
  "right-shift",
  "right-control",
] as const;
export type DictationKey = (typeof DICTATION_KEYS)[number];

export type DictationShortcut =
  | {
      readonly kind: "chord";
      /** macOS's virtual key code (kVK_*), as Carbon takes it. */
      readonly keyCode: number;
      readonly modifiers: readonly DictationModifier[];
    }
  | { readonly kind: "key"; readonly key: DictationKey };

export type DictationChord = Extract<DictationShortcut, { kind: "chord" }>;

/**
 * Like Hex's « Shortcut mode »: hold, with a double tap to talk hands-free;
 * hold only; tap to start and tap to end; a double tap to start (a chord only).
 */
export const DICTATION_MODES = ["hold-or-double-tap", "hold", "tap", "double-tap"] as const;
export type DictationMode = (typeof DICTATION_MODES)[number];

/** A language tag (BCP 47 primary subtag), or « auto »: the model hears it. */
export const DICTATION_LANGUAGE = /^(auto|[a-z]{2,3})$/;

/** How many shortcuts may start a dictation at once (Fn and right ⌥, a chord…). */
export const DICTATION_SHORTCUTS_MAX = 4;

/**
 * How long ⎋ is held to cancel a recording, in ms: a shorter press goes on to
 * the app in front (a window to close while one speaks). A second by
 * default: a press meant for a window lasts about a tenth of one.
 */
export const DICTATION_ESCAPE_HOLDS_MS = [500, 1000, 2000, 3000] as const;
export type DictationEscapeHoldMs = (typeof DICTATION_ESCAPE_HOLDS_MS)[number];

/**
 * The cleanup before the paste (ADR 064): none by default; light (fillers,
 * repeats, self-corrections); rewritten (written prose, lists), with Claude only.
 */
export const DICTATION_CLEANUPS = ["off", "light", "rewrite"] as const;
export type DictationCleanup = (typeof DICTATION_CLEANUPS)[number];

/** Who cleans: this Mac (Qwen3.5 4B) or the user's Claude (ADR 063). */
export const DICTATION_CLEANUP_ENGINES = ["mac", "claude"] as const;
export type DictationCleanupEngine = (typeof DICTATION_CLEANUP_ENGINES)[number];

export interface DictationSettings {
  readonly enabled: boolean;
  /** Each starts the same dictation, in the same mode: one at least, none twice. */
  readonly shortcuts: readonly DictationShortcut[];
  readonly mode: DictationMode;
  /** A catalog artifact id. */
  readonly model: string;
  /** `auto`, or a language the model takes (`fr`, `de`…). */
  readonly language: string;
  readonly sounds: boolean;
  /** How long ⎋ is held to cancel; one of `DICTATION_ESCAPE_HOLDS_MS`. */
  readonly escapeHoldMs: DictationEscapeHoldMs;
  readonly output: "paste" | "copy";
  /** « Recoller la dernière dictée »: none by default. */
  readonly pasteLast: DictationChord | null;
  readonly cleanup: DictationCleanup;
  readonly cleanupWith: DictationCleanupEngine;
}

/** ⌃⌥Space: ⌥Space alone types a non-breaking space in French. */
export const DEFAULT_DICTATION_SHORTCUT: DictationShortcut = {
  kind: "chord",
  keyCode: 49,
  modifiers: ["control", "option"],
};

export const DEFAULT_DICTATION_SETTINGS: DictationSettings = {
  enabled: false,
  shortcuts: [DEFAULT_DICTATION_SHORTCUT],
  mode: "hold-or-double-tap",
  model: "parakeet-ultra-f16",
  language: "auto",
  sounds: true,
  escapeHoldMs: 1000,
  output: "paste",
  pasteLast: null,
  cleanup: "off",
  cleanupWith: "mac",
};

const KEY = "dictation.self";

/**
 * Models a newer one replaced, as a setting may still name them: Parakeet v3,
 * whose place Parakeet Ultra took (2027-01-01). v3 writes until Ultra is
 * downloaded, on the same worker.
 */
const REPLACED_MODELS: Readonly<Record<string, string>> = {
  "parakeet-tdt-0.6b-v3-f16": "parakeet-ultra-f16",
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function shortcutOf(value: unknown): DictationShortcut | null {
  if (!isRecord(value)) return null;
  if (value.kind === "key") {
    const key = DICTATION_KEYS.find((known) => known === value.key);
    return key === undefined ? null : { kind: "key", key };
  }
  return chordOf(value);
}

function chordOf(value: unknown): DictationChord | null {
  if (!isRecord(value)) return null;
  const listed = value.modifiers;
  if (value.kind !== "chord" || !Array.isArray(listed)) return null;
  const { keyCode } = value;
  if (typeof keyCode !== "number" || !Number.isInteger(keyCode) || keyCode < 0 || keyCode > 127) {
    return null;
  }
  const modifiers = DICTATION_MODIFIERS.filter((known) => listed.includes(known));
  return modifiers.length === 0 ? null : { kind: "chord", keyCode, modifiers };
}

/** The same key, or the same chord whatever the modifiers' order. */
export function sameDictationShortcut(a: DictationShortcut, b: DictationShortcut): boolean {
  if (a.kind === "key" || b.kind === "key") {
    return a.kind === "key" && b.kind === "key" && a.key === b.key;
  }
  return (
    a.keyCode === b.keyCode &&
    a.modifiers.length === b.modifiers.length &&
    a.modifiers.every((modifier) => b.modifiers.includes(modifier))
  );
}

/**
 * The shortcuts, read in order, each once. Before the list, one `shortcut`
 * was stored: it becomes a list of one, so nothing is lost.
 */
function shortcutsOf(value: Record<string, unknown>): DictationShortcut[] | null {
  const listed = Array.isArray(value.shortcuts) ? value.shortcuts : [value.shortcut];
  const shortcuts: DictationShortcut[] = [];
  for (const item of listed) {
    const shortcut = shortcutOf(item);
    if (shortcut === null || shortcuts.some((known) => sameDictationShortcut(known, shortcut))) {
      continue;
    }
    if (shortcuts.length < DICTATION_SHORTCUTS_MAX) shortcuts.push(shortcut);
  }
  return shortcuts.length === 0 ? null : shortcuts;
}

/** Reads what was stored over the defaults, field by field. */
export function parseDictationSettings(value: unknown): DictationSettings {
  const d = DEFAULT_DICTATION_SETTINGS;
  if (!isRecord(value)) return d;
  const shortcuts = shortcutsOf(value) ?? d.shortcuts;
  const mode = DICTATION_MODES.find((known) => known === value.mode) ?? d.mode;
  const cleanupWith =
    DICTATION_CLEANUP_ENGINES.find((known) => known === value.cleanupWith) ?? d.cleanupWith;
  const cleanup = DICTATION_CLEANUPS.find((known) => known === value.cleanup) ?? d.cleanup;
  return {
    enabled: typeof value.enabled === "boolean" ? value.enabled : d.enabled,
    shortcuts,
    // A double tap needs a chord: one key alone is held or tapped.
    mode:
      mode === "double-tap" && shortcuts.every((shortcut) => shortcut.kind === "key")
        ? "hold-or-double-tap"
        : mode,
    model:
      typeof value.model === "string" && value.model !== ""
        ? (REPLACED_MODELS[value.model] ?? value.model)
        : d.model,
    language:
      typeof value.language === "string" && DICTATION_LANGUAGE.test(value.language)
        ? value.language
        : d.language,
    sounds: typeof value.sounds === "boolean" ? value.sounds : d.sounds,
    // Stored before ⎋ was held (0.26.0): the default, with nothing to do.
    escapeHoldMs:
      DICTATION_ESCAPE_HOLDS_MS.find((known) => known === value.escapeHoldMs) ?? d.escapeHoldMs,
    output: value.output === "copy" || value.output === "paste" ? value.output : d.output,
    pasteLast: chordOf(value.pasteLast),
    // Rewritten only with Claude: on this Mac it drops and changes words (ADR 064).
    cleanup: cleanup === "rewrite" && cleanupWith === "mac" ? "light" : cleanup,
    cleanupWith,
  };
}

export function dictationSettings(db: Database): DictationSettings {
  const row = db.statement("SELECT value FROM settings WHERE key = ?").get(KEY);
  if (row === undefined) return DEFAULT_DICTATION_SETTINGS;
  try {
    return parseDictationSettings(JSON.parse(str(row, "value")));
  } catch {
    return DEFAULT_DICTATION_SETTINGS;
  }
}

/** Stores the settings as read back: what could not be read is the default. */
export function setDictationSettings(
  db: Database,
  next: DictationSettings,
  nowMs: number,
): DictationSettings {
  const stored = parseDictationSettings(next);
  // An older Sondine reads one `shortcut`: the list's first, rather than its default.
  const written = { ...stored, shortcut: stored.shortcuts[0] };
  db.statement(
    `INSERT INTO settings (key, value, updated_at_ms) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at_ms = excluded.updated_at_ms`,
  ).run(KEY, JSON.stringify(written), nowMs);
  return stored;
}
