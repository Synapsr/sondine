import { chordOf, effectiveBindings, keyAtCode, type ShortcutId } from "./shortcut-rules";

// The dictation's keys (ADR 056) beside the app's (ADR 060). Carbon takes a
// key's place, a virtual key code, so the dictation keeps its chords so; the
// registry keeps keys as they read. Both are compared here, read the way an
// American keyboard reads them, so neither takes a key the other holds: the
// dictation's are global to the Mac, held before any app sees them.

/** KeyboardEvent.code → macOS kVK_* (ANSI positions; Carbon maps the layout itself). */
export const KEY_CODES: Readonly<Record<string, number>> = {
  KeyA: 0,
  KeyS: 1,
  KeyD: 2,
  KeyF: 3,
  KeyH: 4,
  KeyG: 5,
  KeyZ: 6,
  KeyX: 7,
  KeyC: 8,
  KeyV: 9,
  KeyB: 11,
  KeyQ: 12,
  KeyW: 13,
  KeyE: 14,
  KeyR: 15,
  KeyY: 16,
  KeyT: 17,
  Digit1: 18,
  Digit2: 19,
  Digit3: 20,
  Digit4: 21,
  Digit6: 22,
  Digit5: 23,
  Equal: 24,
  Digit9: 25,
  Digit7: 26,
  Minus: 27,
  Digit8: 28,
  Digit0: 29,
  BracketRight: 30,
  KeyO: 31,
  KeyU: 32,
  BracketLeft: 33,
  KeyI: 34,
  KeyP: 35,
  Enter: 36,
  KeyL: 37,
  KeyJ: 38,
  Quote: 39,
  KeyK: 40,
  Semicolon: 41,
  Backslash: 42,
  Comma: 43,
  Slash: 44,
  KeyN: 45,
  KeyM: 46,
  Period: 47,
  Tab: 48,
  Space: 49,
  Backquote: 50,
  Backspace: 51,
  F5: 96,
  F6: 97,
  F7: 98,
  F3: 99,
  F8: 100,
  F9: 101,
  F11: 103,
  F10: 109,
  F12: 111,
  F4: 118,
  F2: 120,
  F1: 122,
  ArrowLeft: 123,
  ArrowRight: 124,
  ArrowDown: 125,
  ArrowUp: 126,
};

export interface DictationChord {
  readonly keyCode: number;
  readonly modifiers: readonly ("command" | "option" | "control" | "shift")[];
}

/** A dictation chord written as the registry writes keys (« Control+Alt+Space »); null for an unknown key. */
export function dictationBinding(chord: DictationChord): string | null {
  const code = Object.entries(KEY_CODES).find(([, keyCode]) => keyCode === chord.keyCode)?.[0];
  const key = code === undefined ? null : keyAtCode(code);
  if (key === null) return null;
  const has = (modifier: DictationChord["modifiers"][number]) => chord.modifiers.includes(modifier);
  return [
    has("command") && "Meta",
    has("control") && "Control",
    has("option") && "Alt",
    has("shift") && "Shift",
    key,
  ]
    .filter((part) => part !== false)
    .join("+");
}

/** The app's action that answers to `chord`, whatever its scope, or null. */
export function actionOnChord(
  chord: DictationChord,
  overrides: Readonly<Partial<Record<ShortcutId, string | null>>>,
): ShortcutId | null {
  const binding = dictationBinding(chord);
  const wanted = binding === null ? null : chordOf(binding);
  if (wanted === null) return null;
  return effectiveBindings(overrides).find(([, bound]) => chordOf(bound) === wanted)?.[0] ?? null;
}

/** Whether `binding` (the registry's) is one of the dictation's chords. */
export function isDictationKey(binding: string, chords: readonly DictationChord[]): boolean {
  const wanted = chordOf(binding);
  return (
    wanted !== null &&
    chords.some((chord) => {
      const own = dictationBinding(chord);
      return own !== null && chordOf(own) === wanted;
    })
  );
}

/**
 * The app's action whose key, as it would answer once these choices are kept
 * (its own, or its default given back by « Rétablir »), is one of the
 * dictation's chords; null when none is.
 */
export function registryActionOnDictation(
  overrides: Readonly<Partial<Record<ShortcutId, string | null>>>,
  chords: readonly DictationChord[],
): ShortcutId | null {
  return (
    effectiveBindings(overrides).find(([, binding]) => isDictationKey(binding, chords))?.[0] ?? null
  );
}

/** What `SONDINE_DEV_CLEANUP` may say (devCleanup). */
export const DEV_CLEANUP = ["ready", "slow"] as const;
export type DevCleanup = (typeof DEV_CLEANUP)[number];

/**
 * `SONDINE_DEV_CLEANUP=ready` or `=slow`, development only: Settings ›
 * Dictée shows this Mac's light cleanup (ADR 064) with its model in, and,
 * with `slow`, too slow here, without a dictation; for screenshots. A
 * packaged app ignores it.
 */
export function devCleanup(
  isPackaged: boolean,
  env: Readonly<Record<string, string | undefined>>,
): DevCleanup | null {
  const value = env["SONDINE_DEV_CLEANUP"];
  if (isPackaged || value === undefined) return null;
  return DEV_CLEANUP.find((known) => known === value) ?? null;
}
