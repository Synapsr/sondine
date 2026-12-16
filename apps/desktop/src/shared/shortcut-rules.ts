// The rules every shortcut follows (Settings ▸ Raccourcis), for the window,
// core and main alike: the actions, where each one fires, its default key,
// how a key is written, the keys the Mac keeps, and when two actions clash.
// A key is written as the person reads it, never as a key's place on the
// keyboard: « Mod+Shift+K », « Control+Alt+Mod+V », « Mod++ ». The window
// records keys this way (registry.ts), core refuses anything else
// (`shortcuts.set`), and main turns them into Electron's accelerators
// (main-shortcuts.ts).

import { ANNOTATE_DEFAULT_SHORTCUT } from "./annotation";

export const SHORTCUT_IDS = [
  "theme.toggle",
  "search.open",
  "palette.open",
  "agent.open",
  "settings.open",
  "settings.find",
  "player.toggle",
  "player.back",
  "player.forward",
  "player.previous",
  "player.next",
  "episode.transcript",
  "episode.summary",
  "episode.context",
  "calendar.previous",
  "calendar.next",
  "calendar.zoomIn",
  "calendar.zoomOut",
  "context.paste",
  "recent.keep",
  "annotation.start",
] as const;
export type ShortcutId = (typeof SHORTCUT_IDS)[number];

export function isShortcutId(value: string): value is ShortcutId {
  return SHORTCUT_IDS.some((id) => id === value);
}

/**
 * Where a shortcut fires: anywhere in the window; while an episode is loaded
 * in the player; on one page (a conversation, the calendar, Settings); from
 * main's menu; or from any app on the Mac, registered by main.
 */
export type ShortcutScope =
  | "global"
  | "player"
  | "episode"
  | "calendar"
  | "settings"
  | "menu"
  | "system";

export interface ShortcutRule {
  readonly scope: ShortcutScope;
  readonly defaultBinding: string | null;
  /** A second key the default also answers to, while the person keeps the default. */
  readonly alsoDefault?: string;
  /**
   * Its key must type one character (a letter, a digit, a sign), never a
   * named key (F5, ←) nor « + »: the helper that holds it finds the key by
   * what it types on the current layout (ADR 065).
   */
  readonly characterKey?: true;
}

export const SHORTCUT_RULES: Readonly<Record<ShortcutId, ShortcutRule>> = {
  // A plain letter flipped the theme on any stray keypress.
  "theme.toggle": { scope: "global", defaultBinding: "Mod+Shift+D" },
  "search.open": { scope: "global", defaultBinding: "Mod+K" },
  "palette.open": { scope: "global", defaultBinding: "Mod+Shift+P" },
  "agent.open": { scope: "global", defaultBinding: "Mod+J" },
  "settings.open": { scope: "menu", defaultBinding: "Mod+," },
  "settings.find": { scope: "settings", defaultBinding: "Mod+F" },
  "player.toggle": { scope: "player", defaultBinding: "Space" },
  "player.back": { scope: "player", defaultBinding: "ArrowLeft" },
  "player.forward": { scope: "player", defaultBinding: "ArrowRight" },
  "player.previous": { scope: "episode", defaultBinding: "ArrowUp" },
  "player.next": { scope: "episode", defaultBinding: "ArrowDown" },
  "episode.transcript": { scope: "episode", defaultBinding: "Mod+1" },
  "episode.summary": { scope: "episode", defaultBinding: "Mod+2" },
  "episode.context": { scope: "episode", defaultBinding: "Mod+3" },
  "calendar.previous": { scope: "calendar", defaultBinding: "ArrowLeft" },
  "calendar.next": { scope: "calendar", defaultBinding: "ArrowRight" },
  // ⌘= and ⌘+ alike: « + » is ⌘⇧= on an American keyboard, its own key on a French one.
  "calendar.zoomIn": { scope: "calendar", defaultBinding: "Mod+=", alsoDefault: "Mod++" },
  "calendar.zoomOut": { scope: "calendar", defaultBinding: "Mod+-" },
  "context.paste": { scope: "system", defaultBinding: "Control+Alt+Mod+V" },
  "recent.keep": { scope: "system", defaultBinding: "Control+Alt+Mod+K" },
  // Held by sondine-annotate during a recorded call, not by main (ADR 065).
  "annotation.start": {
    scope: "system",
    defaultBinding: ANNOTATE_DEFAULT_SHORTCUT,
    characterKey: true,
  },
};

/** A page's own keys: only one page shows at a time. */
const PAGE_SCOPES: readonly ShortcutScope[] = ["episode", "calendar", "settings"];

/**
 * Whether two scopes can be on at once, so one key cannot serve both. A
 * page's key wins over the player's on that page (the calendar's ← and →),
 * so the player and a page never collide; two pages never show together.
 */
export function scopesOverlap(a: ShortcutScope, b: ShortcutScope): boolean {
  if (a === b) return true;
  const aPage = PAGE_SCOPES.includes(a);
  const bPage = PAGE_SCOPES.includes(b);
  if (aPage && bPage) return false;
  if ((aPage && b === "player") || (bPage && a === "player")) return false;
  return true;
}

/** What « Mod » stands for: ⌘ on a Mac, Ctrl elsewhere. */
export type ModKey = "meta" | "control";

export interface ParsedBinding {
  readonly meta: boolean;
  readonly control: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  /** One printable character (letters in capitals), or a named key. */
  readonly key: string;
}

const NAMED_KEYS = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Space",
  "Enter",
  "Escape",
  "Tab",
  "Backspace",
  "Delete",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

const MODIFIERS: Readonly<Record<string, "mod" | "meta" | "control" | "alt" | "shift">> = {
  mod: "mod",
  meta: "meta",
  cmd: "meta",
  command: "meta",
  control: "control",
  ctrl: "control",
  alt: "alt",
  option: "alt",
  shift: "shift",
};

/** A key as written in a binding, or null when it is not one. */
function keyName(part: string): string | null {
  const named = [...NAMED_KEYS].find((name) => name.toLowerCase() === part.toLowerCase());
  if (named !== undefined) return named;
  if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(part)) return part.toUpperCase();
  if (/^[!-~]$/.test(part)) return part.toUpperCase();
  return null;
}

/**
 * A binding read as modifiers and one key; null for anything else: no key,
 * two keys, a key's place (« [KeyL] »), a character outside ASCII.
 */
export function parseBinding(binding: string, mod: ModKey = "meta"): ParsedBinding | null {
  if (binding.length === 0 || binding.length > 64) return null;
  // « Mod++ »: the plus key itself.
  const plus = binding.endsWith("++") || binding === "+";
  const parts = (plus ? binding.slice(0, -1) : binding).split("+").filter((part) => part !== "");
  if (plus) parts.push("+");
  const found = { meta: false, control: false, alt: false, shift: false };
  let key: string | null = null;
  for (const [index, part] of parts.entries()) {
    const modifier = index < parts.length - 1 ? MODIFIERS[part.toLowerCase()] : undefined;
    if (modifier !== undefined) {
      found[modifier === "mod" ? mod : modifier] = true;
      continue;
    }
    if (key !== null) return null;
    key = keyName(part);
    if (key === null) return null;
  }
  return key === null ? null : { ...found, key };
}

/** The binding written one way only, to compare two of them. */
export function chordOf(binding: string, mod: ModKey = "meta"): string | null {
  const parsed = parseBinding(binding, mod);
  if (parsed === null) return null;
  const { meta, control, alt, shift, key } = parsed;
  return [meta && "Meta", control && "Control", alt && "Alt", shift && "Shift", key]
    .filter((part) => part !== false)
    .join("+");
}

/**
 * The keys a Mac keeps for itself or every app (quit, close, copy, paste,
 * undo, select all, hide, minimise, switch apps, Spotlight, force quit,
 * screenshots): never given to an action.
 */
export const RESERVED_BINDINGS: readonly string[] = [
  "Mod+Q",
  "Mod+W",
  "Mod+C",
  "Mod+V",
  "Mod+X",
  "Mod+Z",
  "Mod+Shift+Z",
  "Mod+A",
  "Mod+H",
  "Mod+Alt+H",
  "Mod+M",
  "Mod+Tab",
  "Mod+Space",
  "Control+Space",
  "Mod+`",
  "Mod+Alt+Escape",
  "Mod+Shift+3",
  "Mod+Shift+4",
  "Mod+Shift+5",
];

export type BindingProblem = "invalid" | "reserved" | "needs-modifier" | "needs-character";

/** What is wrong with `binding` for `id`, or null when it may be used. */
export function bindingProblem(
  id: ShortcutId,
  binding: string,
  mod: ModKey = "meta",
): BindingProblem | null {
  const parsed = parseBinding(binding, mod);
  if (parsed === null) return "invalid";
  const chord = chordOf(binding, mod);
  if (RESERVED_BINDINGS.some((reserved) => chordOf(reserved, mod) === chord)) return "reserved";
  // From any app, a key without ⌘, ⌃ or ⌥ would take what the person types.
  if (SHORTCUT_RULES[id].scope === "system" && !parsed.meta && !parsed.control && !parsed.alt)
    return "needs-modifier";
  if (SHORTCUT_RULES[id].characterKey === true && (parsed.key.length !== 1 || parsed.key === "+"))
    return "needs-character";
  return null;
}

/** The keys each action answers to: its own or its default, and the default's second key. */
export function effectiveBindings(
  overrides: Readonly<Partial<Record<ShortcutId, string | null>>>,
): [ShortcutId, string][] {
  return SHORTCUT_IDS.flatMap((id): [ShortcutId, string][] => {
    const override = overrides[id];
    if (override === null) return [];
    if (override !== undefined) return [[id, override]];
    const { defaultBinding, alsoDefault } = SHORTCUT_RULES[id];
    return [
      ...(defaultBinding === null ? [] : [[id, defaultBinding] as [ShortcutId, string]]),
      ...(alsoDefault === undefined ? [] : [[id, alsoDefault] as [ShortcutId, string]]),
    ];
  });
}

/** Two actions on one key where both can be on at once; null when there are none. */
export function firstConflict(
  overrides: Readonly<Partial<Record<ShortcutId, string | null>>>,
  mod: ModKey = "meta",
): readonly [ShortcutId, ShortcutId] | null {
  const bound = effectiveBindings(overrides).map(
    ([id, binding]) => [id, chordOf(binding, mod)] as const,
  );
  for (const [index, [id, chord]] of bound.entries()) {
    if (chord === null) continue;
    for (const [other, otherChord] of bound.slice(index + 1)) {
      if (
        other !== id &&
        otherChord === chord &&
        scopesOverlap(SHORTCUT_RULES[id].scope, SHORTCUT_RULES[other].scope)
      )
        return [id, other];
    }
  }
  return null;
}

export type OverridesProblem =
  | { readonly id: string; readonly problem: "unknown-action" | BindingProblem }
  | { readonly id: ShortcutId; readonly problem: "conflict"; readonly with: ShortcutId };

/** The first thing wrong with a set of choices, or null when core may keep them. */
export function overridesProblem(
  overrides: Readonly<Record<string, string | null>>,
  mod: ModKey = "meta",
): OverridesProblem | null {
  const known: Partial<Record<ShortcutId, string | null>> = {};
  for (const [id, binding] of Object.entries(overrides)) {
    if (!isShortcutId(id)) return { id, problem: "unknown-action" };
    if (binding !== null) {
      const problem = bindingProblem(id, binding, mod);
      if (problem !== null) return { id, problem };
    }
    known[id] = binding;
  }
  const conflict = firstConflict(known, mod);
  return conflict === null ? null : { id: conflict[0], problem: "conflict", with: conflict[1] };
}

/**
 * A key's place, as an older version recorded it (« [KeyL] »), read as the
 * key an American keyboard has there; null for a place with no such key.
 */
export function keyAtCode(code: string): string | null {
  const letter = /^Key([A-Z])$/.exec(code)?.[1];
  if (letter !== undefined) return letter;
  const digit = /^(?:Digit|Numpad)([0-9])$/.exec(code)?.[1];
  if (digit !== undefined) return digit;
  const named: Readonly<Record<string, string>> = {
    Minus: "-",
    Equal: "=",
    Comma: ",",
    Period: ".",
    Slash: "/",
    Semicolon: ";",
    Quote: "'",
    BracketLeft: "[",
    BracketRight: "]",
    Backslash: "\\",
    Backquote: "`",
    NumpadAdd: "+",
    NumpadSubtract: "-",
  };
  return named[code] ?? (keyName(code) === code ? code : null);
}

/** « Mod+[KeyL] » as « Mod+L »; a binding without places stays as it is. */
export function withoutPlaces(binding: string): string | null {
  let unreadable = false;
  const written = binding.replace(/\[([A-Za-z0-9]+)\]/g, (_match, code: string) => {
    const key = keyAtCode(code);
    if (key === null) unreadable = true;
    return key ?? "";
  });
  return unreadable ? null : written;
}
