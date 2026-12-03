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

export interface DictationSettings {
  readonly enabled: boolean;
  readonly shortcut: DictationShortcut;
  readonly mode: DictationMode;
  /** A catalog artifact id. */
  readonly model: string;
  /** `auto`, or a language the model takes (`fr`, `de`…). */
  readonly language: string;
  readonly sounds: boolean;
  readonly output: "paste" | "copy";
  /** « Recoller la dernière dictée »: none by default. */
  readonly pasteLast: DictationChord | null;
}

/** ⌃⌥Space: ⌥Space alone types a non-breaking space in French. */
export const DEFAULT_DICTATION_SHORTCUT: DictationShortcut = {
  kind: "chord",
  keyCode: 49,
  modifiers: ["control", "option"],
};

export const DEFAULT_DICTATION_SETTINGS: DictationSettings = {
  enabled: false,
  shortcut: DEFAULT_DICTATION_SHORTCUT,
  mode: "hold-or-double-tap",
  model: "parakeet-tdt-0.6b-v3-f16",
  language: "auto",
  sounds: true,
  output: "paste",
  pasteLast: null,
};

const KEY = "dictation.self";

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

/** Reads what was stored over the defaults, field by field. */
export function parseDictationSettings(value: unknown): DictationSettings {
  const d = DEFAULT_DICTATION_SETTINGS;
  if (!isRecord(value)) return d;
  const shortcut = shortcutOf(value.shortcut) ?? d.shortcut;
  const mode = DICTATION_MODES.find((known) => known === value.mode) ?? d.mode;
  return {
    enabled: typeof value.enabled === "boolean" ? value.enabled : d.enabled,
    shortcut,
    // A double tap needs a chord: one key alone is held or tapped.
    mode: mode === "double-tap" && shortcut.kind === "key" ? "hold-or-double-tap" : mode,
    model: typeof value.model === "string" && value.model !== "" ? value.model : d.model,
    language:
      typeof value.language === "string" && DICTATION_LANGUAGE.test(value.language)
        ? value.language
        : d.language,
    sounds: typeof value.sounds === "boolean" ? value.sounds : d.sounds,
    output: value.output === "copy" || value.output === "paste" ? value.output : d.output,
    pasteLast: chordOf(value.pasteLast),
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
  db.statement(
    `INSERT INTO settings (key, value, updated_at_ms) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at_ms = excluded.updated_at_ms`,
  ).run(KEY, JSON.stringify(stored), nowMs);
  return stored;
}
