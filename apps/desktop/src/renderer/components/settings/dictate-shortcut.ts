import type { DictationShortcut } from "@sondine/api";

// The dictation's chord (ADR 056): what the window records from a keydown,
// as macOS's virtual key code (what Carbon takes), and how it reads.

/** KeyboardEvent.code → macOS kVK_* (ANSI positions; Carbon maps the layout itself). */
const KEY_CODES: Readonly<Record<string, number>> = {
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

const NAMED: Readonly<Record<number, string>> = {
  36: "↩",
  48: "⇥",
  49: "Space",
  51: "⌫",
  123: "←",
  124: "→",
  125: "↓",
  126: "↑",
};

const MODIFIER_SYMBOLS = { control: "⌃", option: "⌥", shift: "⇧", command: "⌘" } as const;
const ORDER = ["control", "option", "shift", "command"] as const;

/** The chord a keydown makes, or null for a key alone, a modifier, or an unknown key. */
export function chordOf(event: {
  readonly code: string;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly metaKey: boolean;
}): Extract<DictationShortcut, { kind: "chord" }> | null {
  const keyCode = KEY_CODES[event.code];
  if (keyCode === undefined) return null;
  const modifiers = ORDER.filter(
    (modifier) =>
      ({
        control: event.ctrlKey,
        option: event.altKey,
        shift: event.shiftKey,
        command: event.metaKey,
      })[modifier],
  );
  // Shift alone types a capital: never a shortcut.
  if (modifiers.length === 0 || (modifiers.length === 1 && modifiers[0] === "shift")) return null;
  return { kind: "chord", keyCode, modifiers };
}

/** « ⌃⌥Space », « ⌘⇧D »; `space` names the space bar in the user's language. */
export function chordLabel(
  shortcut: Extract<DictationShortcut, { kind: "chord" }>,
  space: string,
): string {
  const symbols = ORDER.filter((modifier) => shortcut.modifiers.includes(modifier))
    .map((modifier) => MODIFIER_SYMBOLS[modifier])
    .join("");
  const named = NAMED[shortcut.keyCode];
  const key =
    named === "Space"
      ? space
      : (named ??
        Object.entries(KEY_CODES)
          .find(([, code]) => code === shortcut.keyCode)?.[0]
          .replace(/^(Key|Digit)/u, "") ??
        `#${shortcut.keyCode}`);
  return `${symbols}${key}`;
}

type SoloKey = Extract<DictationShortcut, { kind: "key" }>["key"];

/** A modifier pressed and let go alone, by its physical code; Fn never reaches the window. */
const SOLO_KEYS: Readonly<Record<string, SoloKey>> = {
  AltLeft: "left-option",
  AltRight: "right-option",
  MetaRight: "right-command",
  ShiftRight: "right-shift",
  ControlRight: "right-control",
};

/** The key alone a physical code names, or null (a left ⌘, ⇧ or ⌃ is too common alone). */
export function soloKeyOf(code: string): SoloKey | null {
  return SOLO_KEYS[code] ?? null;
}
