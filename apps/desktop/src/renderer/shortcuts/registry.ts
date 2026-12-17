import {
  formatForDisplay,
  matchesKeyboardEvent,
  hasNonModifierKey,
  normalizeHotkey,
  validateHotkey,
  type HotkeyChord,
} from "@tanstack/react-hotkeys";
import * as z from "zod";
import {
  bindingProblem,
  isShortcutId,
  type BindingProblem,
  keyAtCode,
  parseBinding,
  SHORTCUT_IDS,
  SHORTCUT_RULES,
  scopesOverlap,
  withoutPlaces,
  type ModKey,
  type ShortcutId,
  type ShortcutRule,
  type ShortcutScope,
} from "../../shared/shortcut-rules";
import { m } from "../paraglide/messages.js";

// The one typed shortcut registry (architecture §11, handbook web
// conventions): action ids, labels, keywords, scopes, default bindings,
// persisted overrides, conflict detection and display. The command palette
// and the direct hotkeys both read it. The ids, scopes, defaults and the
// rules a key follows are shared with core and main (shared/shortcut-rules.ts):
// a key is always written as the person reads it (« Mod+L »), never as its
// place on the keyboard. TanStack Hotkeys (beta) is used only here and in
// shortcuts-provider.tsx, so it can be replaced.

export { isShortcutId, SHORTCUT_IDS, scopesOverlap, type ShortcutId, type ShortcutScope };

export type ShortcutPlatform = "mac" | "windows" | "linux";

/**
 * An action as the window shows it, with its rule (where it fires, single
 * keys never while typing nor on a control that uses the key itself; its
 * default key).
 */
export interface ShortcutAction extends ShortcutRule {
  readonly label: () => string;
  /** Extra words the command palette matches, in both languages. */
  readonly keywords: readonly string[];
  /** Its muted line in Settings ▸ Raccourcis, when its name needs one. */
  readonly detail?: () => string;
  /** Its part of Settings ▸ Raccourcis. */
  readonly group: ShortcutGroup;
}

export const SHORTCUT_GROUPS = [
  "general",
  "playback",
  "conversation",
  "calendar",
  "system",
] as const;
export type ShortcutGroup = (typeof SHORTCUT_GROUPS)[number];

const TEXTS: Readonly<Record<ShortcutId, Omit<ShortcutAction, keyof ShortcutRule>>> = {
  "theme.toggle": {
    label: () => m.shortcut_toggle_theme(),
    keywords: ["theme", "dark", "light", "thème", "sombre", "clair"],
    group: "general",
  },
  "search.open": {
    label: () => m.shortcut_search(),
    keywords: ["search", "find", "rechercher", "chercher", "trouver"],
    group: "general",
  },
  "palette.open": {
    label: () => m.shortcut_command_palette(),
    keywords: ["command", "palette", "commande", "actions"],
    group: "general",
  },
  "agent.open": {
    label: () => m.shortcut_agent(),
    keywords: ["agent", "ask", "chat", "claude", "demander", "discussion"],
    group: "general",
  },
  "player.toggle": {
    label: () => m.shortcut_player_toggle(),
    keywords: ["play", "pause", "lecture", "lire"],
    group: "playback",
  },
  "player.back": {
    label: () => m.shortcut_player_back(),
    keywords: ["back", "rewind", "reculer", "arrière"],
    group: "playback",
  },
  "player.forward": {
    label: () => m.shortcut_player_forward(),
    keywords: ["forward", "skip", "avancer", "avant"],
    group: "playback",
  },
  "player.previous": {
    label: () => m.shortcut_player_previous(),
    keywords: ["previous", "sentence", "précédent", "phrase"],
    group: "playback",
  },
  "player.next": {
    label: () => m.shortcut_player_next(),
    keywords: ["next", "sentence", "suivant", "phrase"],
    group: "playback",
  },
  "settings.open": {
    label: () => m.shortcut_settings_open(),
    keywords: ["settings", "preferences", "réglages", "préférences"],
    group: "general",
  },
  "settings.find": {
    label: () => m.shortcut_settings_find(),
    keywords: ["settings", "search", "réglages", "rechercher"],
    group: "general",
  },
  "episode.transcript": {
    label: () => m.shortcut_episode_transcript(),
    keywords: ["transcript", "tab", "transcription", "onglet"],
    group: "conversation",
  },
  "episode.summary": {
    label: () => m.shortcut_episode_summary(),
    keywords: ["summary", "tab", "résumé", "onglet"],
    group: "conversation",
  },
  "episode.context": {
    label: () => m.shortcut_episode_context(),
    keywords: ["context", "tab", "contexte", "onglet"],
    group: "conversation",
  },
  "calendar.previous": {
    label: () => m.shortcut_calendar_previous(),
    keywords: ["calendar", "previous", "calendrier", "précédent"],
    group: "calendar",
  },
  "calendar.next": {
    label: () => m.shortcut_calendar_next(),
    keywords: ["calendar", "next", "calendrier", "suivant"],
    group: "calendar",
  },
  "calendar.zoomIn": {
    label: () => m.shortcut_calendar_zoom_in(),
    keywords: ["calendar", "zoom", "calendrier", "agrandir"],
    group: "calendar",
  },
  "calendar.zoomOut": {
    label: () => m.shortcut_calendar_zoom_out(),
    keywords: ["calendar", "zoom", "calendrier", "réduire"],
    group: "calendar",
  },
  "context.paste": {
    label: () => m.tray_paste(),
    keywords: ["clipboard", "paste", "context", "presse-papiers", "coller", "contexte"],
    group: "system",
  },
  "recent.keep": {
    label: () => m.tray_keep(),
    keywords: ["keep", "recent", "garder", "minutes"],
    group: "system",
  },
  "annotation.start": {
    label: () => m.shortcut_annotation_start(),
    detail: () => m.shortcut_annotation_start_detail(),
    keywords: ["annotate", "annoter", "call", "appel", "screen", "écran", "draw", "dessiner"],
    group: "system",
  },
};

/** A record with one value per action, made by `make`. */
function byId<T>(make: (id: ShortcutId) => T): Readonly<Record<ShortcutId, T>> {
  return {
    "theme.toggle": make("theme.toggle"),
    "search.open": make("search.open"),
    "palette.open": make("palette.open"),
    "agent.open": make("agent.open"),
    "settings.open": make("settings.open"),
    "settings.find": make("settings.find"),
    "player.toggle": make("player.toggle"),
    "player.back": make("player.back"),
    "player.forward": make("player.forward"),
    "player.previous": make("player.previous"),
    "player.next": make("player.next"),
    "episode.transcript": make("episode.transcript"),
    "episode.summary": make("episode.summary"),
    "episode.context": make("episode.context"),
    "calendar.previous": make("calendar.previous"),
    "calendar.next": make("calendar.next"),
    "calendar.zoomIn": make("calendar.zoomIn"),
    "calendar.zoomOut": make("calendar.zoomOut"),
    "context.paste": make("context.paste"),
    "recent.keep": make("recent.keep"),
    "annotation.start": make("annotation.start"),
  };
}

export const SHORTCUT_ACTIONS: Readonly<Record<ShortcutId, ShortcutAction>> = byId((id) => ({
  ...SHORTCUT_RULES[id],
  ...TEXTS[id],
}));

/** The groups' names, in Settings ▸ Raccourcis. */
export const SHORTCUT_GROUP_LABELS: Readonly<Record<ShortcutGroup, () => string>> = {
  general: () => m.shortcut_group_general(),
  playback: () => m.shortcut_group_playback(),
  conversation: () => m.shortcut_group_conversation(),
  calendar: () => m.shortcut_group_calendar(),
  system: () => m.shortcut_group_system(),
};

/** The user's changes: a binding string, or null to unbind. Missing ids keep their default. */
export type ShortcutOverrides = Readonly<Partial<Record<ShortcutId, string | null>>>;

export type ShortcutBindings = Readonly<Record<ShortcutId, HotkeyChord | null>>;

/** What « Mod » stands for on this platform. */
export const modKey = (platform: ShortcutPlatform): ModKey =>
  platform === "mac" ? "meta" : "control";

/**
 * The canonical chord for a binding, or null when it is not a usable
 * shortcut. A key's place an older version recorded (« [KeyL] ») reads as
 * the key (« L »).
 */
export function normalizeBinding(binding: string, platform: ShortcutPlatform): HotkeyChord | null {
  const written = withoutPlaces(binding);
  if (written === null || parseBinding(written, modKey(platform)) === null) return null;
  if (!validateHotkey(written).valid || !hasNonModifierKey(written, platform)) return null;
  return normalizeHotkey(written, platform);
}

export function resolveBindings(
  overrides: ShortcutOverrides,
  platform: ShortcutPlatform,
): ShortcutBindings {
  return byId((id) => {
    const override = overrides[id];
    const binding = override === undefined ? SHORTCUT_ACTIONS[id].defaultBinding : override;
    return binding === null ? null : normalizeBinding(binding, platform);
  });
}

/** The second key a default answers to (⌘+ with ⌘=), while the person keeps the default. */
export function resolveAliases(
  overrides: ShortcutOverrides,
  platform: ShortcutPlatform,
): Readonly<Partial<Record<ShortcutId, HotkeyChord>>> {
  const aliases: Partial<Record<ShortcutId, HotkeyChord>> = {};
  for (const id of SHORTCUT_IDS) {
    const also = SHORTCUT_RULES[id].alsoDefault;
    const chord =
      also === undefined || overrides[id] !== undefined ? null : normalizeBinding(also, platform);
    if (chord !== null) aliases[id] = chord;
  }
  return aliases;
}

export interface ShortcutConflict {
  readonly binding: HotkeyChord;
  readonly ids: readonly ShortcutId[];
}

/**
 * Bindings two actions share where both can be on at once (scopesOverlap),
 * a default's second key included. `Mod+K` and `Meta+K` are the same chord
 * on a Mac.
 */
export function findConflicts(
  bindings: ShortcutBindings,
  aliases: Readonly<Partial<Record<ShortcutId, HotkeyChord>>> = {},
): ShortcutConflict[] {
  const byBinding = new Map<HotkeyChord, ShortcutId[]>();
  const add = (id: ShortcutId, binding: HotkeyChord | null | undefined) => {
    if (binding === null || binding === undefined) return;
    const ids = byBinding.get(binding) ?? [];
    if (!ids.includes(id)) byBinding.set(binding, [...ids, id]);
  };
  for (const id of SHORTCUT_IDS) {
    add(id, bindings[id]);
    add(id, aliases[id]);
  }
  const conflicts: ShortcutConflict[] = [];
  for (const [binding, ids] of byBinding) {
    const clashing = ids.filter((id) =>
      ids.some(
        (other) =>
          other !== id && scopesOverlap(SHORTCUT_ACTIONS[id].scope, SHORTCUT_ACTIONS[other].scope),
      ),
    );
    if (clashing.length > 1) conflicts.push({ binding, ids: clashing });
  }
  return conflicts;
}

export type RebindResult =
  | { readonly ok: true; readonly overrides: ShortcutOverrides }
  | { readonly ok: false; readonly reason: BindingProblem }
  | { readonly ok: false; readonly reason: "conflict"; readonly conflictsWith: ShortcutId };

/**
 * Binds `id` to `binding` (null unbinds it), refusing what core would refuse
 * (shortcut-rules.ts): a binding that is none, a key the Mac keeps, a key
 * from any app without ⌘, ⌃ or ⌥, a named key where one character is
 * needed (the annotation key), a key another action has.
 */
export function rebind(
  overrides: ShortcutOverrides,
  id: ShortcutId,
  binding: string | null,
  platform: ShortcutPlatform,
): RebindResult {
  const chord = binding === null ? null : normalizeBinding(binding, platform);
  if (binding !== null && chord === null) return { ok: false, reason: "invalid" };
  if (chord !== null) {
    const problem = bindingProblem(id, chord, modKey(platform));
    if (problem !== null) return { ok: false, reason: problem };
  }
  const next: ShortcutOverrides = { ...overrides, [id]: chord };
  const conflict = findConflicts(
    resolveBindings(next, platform),
    resolveAliases(next, platform),
  ).find((found) => found.ids.includes(id));
  const other = conflict?.ids.find((candidate) => candidate !== id);
  if (other !== undefined) return { ok: false, reason: "conflict", conflictsWith: other };
  return { ok: true, overrides: next };
}

/** Drops the override so `id` uses its default again. */
export function resetBinding(overrides: ShortcutOverrides, id: ShortcutId): ShortcutOverrides {
  const { [id]: _removed, ...rest } = overrides;
  return rest;
}

const StoredOverrides = z.record(z.string(), z.string().max(64).nullable());

/**
 * Reads persisted overrides, dropping unknown actions, invalid bindings, and
 * any override that collides with another binding (that action falls back to
 * its default). Never throws: a broken store means defaults.
 */
export function parseOverrides(
  raw: unknown,
  platform: ShortcutPlatform,
): { overrides: ShortcutOverrides; dropped: string[] } {
  const parsed = StoredOverrides.safeParse(raw);
  if (!parsed.success)
    return { overrides: {}, dropped: raw === null || raw === undefined ? [] : ["*"] };
  let overrides: ShortcutOverrides = {};
  const dropped: string[] = [];
  for (const [id, binding] of Object.entries(parsed.data)) {
    if (!isShortcutId(id)) {
      dropped.push(id);
      continue;
    }
    const result = rebind(overrides, id, binding, platform);
    if (result.ok) overrides = result.overrides;
    else dropped.push(id);
  }
  // An override can also collide with a default applied after it.
  for (const conflict of findConflicts(
    resolveBindings(overrides, platform),
    resolveAliases(overrides, platform),
  )) {
    for (const id of conflict.ids) {
      if (overrides[id] !== undefined) {
        overrides = resetBinding(overrides, id);
        dropped.push(id);
      }
    }
  }
  return { overrides, dropped };
}

/** "⌘ K" on a Mac, "Ctrl+K" elsewhere. */
export function displayBinding(binding: HotkeyChord, platform: ShortcutPlatform): string {
  return formatForDisplay(binding, { platform });
}

/** Where the window kept the user's choices before core did (Settings ▸ Raccourcis). */
export const SHORTCUTS_STORAGE_KEY = "sondine.shortcuts";

/**
 * The choices an older version kept in the window's storage, to move them
 * once into core; none when there are none or they do not parse.
 */
export function legacyOverrides(
  storage: Pick<Storage, "getItem">,
  platform: ShortcutPlatform,
): ShortcutOverrides {
  try {
    const text = storage.getItem(SHORTCUTS_STORAGE_KEY);
    return text === null ? {} : parseOverrides(JSON.parse(text), platform).overrides;
  } catch {
    return {};
  }
}

/**
 * Moves an older version's choices into core, once: only when core has none,
 * and the window's copy goes only once core has kept them. A failed save
 * leaves it, for the next try.
 */
export async function moveLegacyOverrides(
  stored: Readonly<Record<string, string | null>>,
  storage: Pick<Storage, "getItem" | "removeItem">,
  platform: ShortcutPlatform,
  save: (overrides: ShortcutOverrides) => Promise<unknown>,
): Promise<void> {
  const old = legacyOverrides(storage, platform);
  if (Object.keys(stored).length === 0 && Object.keys(old).length > 0) await save(old);
  storage.removeItem(SHORTCUTS_STORAGE_KEY);
}

const MODIFIER_NAMES = new Set([
  "Meta",
  "Control",
  "Alt",
  "Shift",
  "AltGraph",
  "CapsLock",
  "Fn",
  "OS",
]);
const NAMED_KEYS = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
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

/**
 * The key a person pressed, as Settings ▸ Raccourcis keeps it: what the key
 * types on their keyboard (« L », « + », « @ », « ArrowLeft »), with ⇧ only
 * where it did not make the character itself; where ⌥ typed a character no
 * shortcut can name (⌥V types « √ »), the key's place names it. Only a
 * binding the matcher fires on for this very press is kept, so what is
 * recorded always works. Null for a modifier alone, or a key no shortcut
 * can name.
 */
export function bindingFromPress(
  event: KeyboardEvent,
  platform: ShortcutPlatform,
): HotkeyChord | null {
  if (MODIFIER_NAMES.has(event.key)) return null;
  const mac = platform === "mac";
  const written = (key: string, shift: boolean) =>
    [
      (mac ? event.metaKey : event.ctrlKey) && "Mod",
      (mac ? event.ctrlKey : event.metaKey) && (mac ? "Control" : "Meta"),
      event.altKey && "Alt",
      shift && "Shift",
      key,
    ]
      .filter((part) => part !== false)
      .join("+");
  const candidates: string[] = [];
  if (event.key === " " || event.code === "Space")
    candidates.push(written("Space", event.shiftKey));
  else if (NAMED_KEYS.has(event.key) || /^F([1-9]|1[0-9]|2[0-4])$/.test(event.key))
    candidates.push(written(event.key, event.shiftKey));
  else if (/^[a-z0-9]$/i.test(event.key))
    candidates.push(written(event.key.toUpperCase(), event.shiftKey));
  // A symbol as typed: ⇧ made it (« + » is ⇧= on an American keyboard).
  else if (/^[!-~]$/.test(event.key)) candidates.push(written(event.key, false));
  const place = keyAtCode(event.code);
  if (place !== null) candidates.push(written(place, event.shiftKey));
  for (const candidate of candidates) {
    const chord = normalizeBinding(candidate, platform);
    if (chord !== null && matchesKeyboardEvent(event, chord, platform)) return chord;
  }
  return null;
}

/**
 * Puts `id`'s default back, unless another action took that key meanwhile:
 * then nothing changes and the result says which one has it.
 */
export function resetOne(
  overrides: ShortcutOverrides,
  id: ShortcutId,
  platform: ShortcutPlatform,
): RebindResult {
  const next = resetBinding(overrides, id);
  const conflict = findConflicts(
    resolveBindings(next, platform),
    resolveAliases(next, platform),
  ).find((found) => found.ids.includes(id));
  const other = conflict?.ids.find((candidate) => candidate !== id);
  return other === undefined
    ? { ok: true, overrides: next }
    : { ok: false, reason: "conflict", conflictsWith: other };
}
