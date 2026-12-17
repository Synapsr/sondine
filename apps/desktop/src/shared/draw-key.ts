import { drawKeyModifier, parseDrawKey, type DrawKeyPart } from "@sondine/protocol";
import type { DictationChord } from "./dictation-keys";
import { parseBinding } from "./shortcut-rules";

// The key held to draw during a recorded call (ADR 065, amended 2026-12-16),
// chosen in Settings ▸ Raccourcis beside the capture key: modifiers only, read
// by sondine-annotate from each pointer event, so no permission beyond Screen
// Recording. Any modifier alone, on either side or one side, Fn (🌐), or a
// combination of modifiers. A letter is never offered: holding one would need
// the keyboard watched (Input Monitoring) or the key taken from every app.

/**
 * What Settings offers, in this order: the keys alone, then the combinations;
 * and the order a held draw key gives way in (`freeDrawKey`). ⌃ first, Téo's
 * default (ADR 065): it serves almost nothing alone on macOS. Then one side of
 * it, the other side being the dictation's. Then ⇧, Hex's, which every
 * capital and ⇧-click share; then ⌥ and ⌘, which shortcuts and dictations
 * hold more often; Fn last, macOS's own and the dictation's.
 */
export const DRAW_KEY_CHOICES: readonly string[] = [
  "control",
  "left-control",
  "right-control",
  "shift",
  "left-shift",
  "right-shift",
  "option",
  "left-option",
  "right-option",
  "command",
  "left-command",
  "right-command",
  "fn",
  "control+option",
  "control+shift",
  "option+shift",
  "command+shift",
  "command+option",
  "control+option+shift",
];

const SYMBOLS: Readonly<Record<string, string>> = {
  shift: "⇧",
  option: "⌥",
  command: "⌘",
  control: "⌃",
  fn: "Fn",
};

/** A part as the window writes it: « ⇧ », « ⌥ droite » (the side's word comes from the caller). */
export function drawKeyParts(
  value: string,
): readonly { readonly symbol: string; readonly side: "left" | "right" | null }[] | null {
  const parts = parseDrawKey(value);
  if (parts === null) return null;
  return parts.map((part) => ({
    symbol: SYMBOLS[drawKeyModifier(part)] ?? part,
    side: part.startsWith("left-") ? "left" : part.startsWith("right-") ? "right" : null,
  }));
}

/**
 * The draw key once annotating is turned on: `current` when nothing holds it,
 * else the first choice nothing holds, else none.
 */
export function freeDrawKey(
  current: string | null,
  taken: Parameters<typeof drawKeyProblem>[1],
): string | null {
  if (current === null || drawKeyProblem(current, taken) === null) return current;
  return DRAW_KEY_CHOICES.find((choice) => drawKeyProblem(choice, taken) === null) ?? null;
}

/** The dictation's own keys alone (ADR 056), as its settings name them. */
const DICTATION_SOLO_KEYS = [
  "fn",
  "left-option",
  "right-option",
  "right-command",
  "right-shift",
  "right-control",
] as const;
export type DictationSoloKey = (typeof DICTATION_SOLO_KEYS)[number];

export function isDictationSoloKey(key: string): key is DictationSoloKey {
  return DICTATION_SOLO_KEYS.some((known) => known === key);
}

export type DrawKeyProblem = "invalid" | "dictation" | "shortcut";

/** Whether two parts can be the same key held: one modifier, sides that meet. */
function overlaps(a: DrawKeyPart, b: DrawKeyPart): boolean {
  if (drawKeyModifier(a) !== drawKeyModifier(b)) return false;
  const side = (part: DrawKeyPart) =>
    part.startsWith("left-") ? "left" : part.startsWith("right-") ? "right" : "either";
  const [sa, sb] = [side(a), side(b)];
  return sa === "either" || sb === "either" || sa === sb;
}

const CHORD_PARTS: Readonly<Record<DictationChord["modifiers"][number], DrawKeyPart>> = {
  command: "command",
  option: "option",
  control: "control",
  shift: "shift",
};

/** The modifiers alone, as a set of names, to compare a combination with a chord's. */
const modifierSet = (parts: readonly DrawKeyPart[]) =>
  [...new Set(parts.map(drawKeyModifier))].sort().join("+");

/**
 * What is wrong with `value` as the draw key, or null: not a draw key; one the
 * dictation holds (a key alone it listens to, or the modifiers of one of its
 * chords: holding them to dictate would draw); the capture key's modifiers
 * (holding them to capture would draw).
 */
export function drawKeyProblem(
  value: string,
  taken: {
    readonly dictationKeys: readonly DictationSoloKey[];
    readonly dictationChords: readonly DictationChord[];
    readonly annotateShortcut: string | null;
  },
): DrawKeyProblem | null {
  const parts = parseDrawKey(value);
  if (parts === null) return "invalid";
  if (
    parts.length === 1 &&
    taken.dictationKeys.some((key) => parts[0] !== undefined && overlaps(parts[0], key))
  )
    return "dictation";
  const own = modifierSet(parts);
  if (
    taken.dictationChords.some(
      (chord) => modifierSet(chord.modifiers.map((modifier) => CHORD_PARTS[modifier])) === own,
    )
  )
    return "dictation";
  const shortcut =
    taken.annotateShortcut === null ? null : parseBinding(taken.annotateShortcut, "meta");
  if (shortcut !== null) {
    const held: DrawKeyPart[] = [
      ...(shortcut.meta ? (["command"] as const) : []),
      ...(shortcut.control ? (["control"] as const) : []),
      ...(shortcut.alt ? (["option"] as const) : []),
      ...(shortcut.shift ? (["shift"] as const) : []),
    ];
    if (modifierSet(held) === own) return "shortcut";
  }
  return null;
}
