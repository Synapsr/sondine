import type { DictationShortcut } from "@sondine/api";
import { KEY_CODES } from "../../../shared/dictation-keys";

// The dictation's chord (ADR 056): what the window records from a keydown,
// as macOS's virtual key code (what Carbon takes), and how it reads.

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

const sameShortcut = (a: DictationShortcut, b: DictationShortcut) =>
  a.kind === "key" || b.kind === "key"
    ? a.kind === "key" && b.kind === "key" && a.key === b.key
    : a.keyCode === b.keyCode &&
      a.modifiers.length === b.modifiers.length &&
      a.modifiers.every((modifier) => b.modifiers.includes(modifier));

/** The same list with `next` at `index` (or added), each once: null when it would list one twice. */
export function withShortcut(
  shortcuts: readonly DictationShortcut[],
  next: DictationShortcut,
  index: number,
): DictationShortcut[] | null {
  if (shortcuts.some((known, at) => at !== index && sameShortcut(known, next))) return null;
  const listed = [...shortcuts];
  listed.splice(index, 1, next);
  return listed;
}

/** Shown at the shortcut row's hover, or a keyboard's focus in it. */
export const ON_ROW_HOVER =
  "opacity-0 transition-opacity group-hover/shortcuts:opacity-100 group-has-[:focus-visible]/shortcuts:opacity-100";
