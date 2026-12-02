import {
  formatForDisplay,
  hasNonModifierKey,
  normalizeHotkey,
  validateHotkey,
  type HotkeyChord,
} from "@tanstack/react-hotkeys";
import * as z from "zod";
import { MAIN_SHORTCUT_DEFAULTS } from "../../shared/main-shortcuts";
import { m } from "../paraglide/messages.js";

// The one typed shortcut registry (architecture §11, handbook web
// conventions): action ids, labels, keywords, scopes, default bindings,
// persisted overrides, conflict detection and display. The command palette
// and the direct hotkeys both read it. TanStack Hotkeys (beta) is used only
// here and in use-shortcut.ts, so it can be replaced.

export type ShortcutPlatform = "mac" | "windows" | "linux";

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
] as const;
export type ShortcutId = (typeof SHORTCUT_IDS)[number];

export interface ShortcutAction {
  readonly label: () => string;
  /** Extra words the command palette matches, in both languages. */
  readonly keywords: readonly string[];
  /**
   * Where the shortcut fires (single keys never while typing, nor on a
   * control that uses the key itself): anywhere in the window; while an
   * episode is loaded in the player; on one page (a conversation, the
   * calendar, Settings); from main's menu; or from any app on the Mac,
   * registered by main (shared/main-shortcuts.ts).
   */
  readonly scope: ShortcutScope;
  /** Its part of Settings ▸ Raccourcis. */
  readonly group: ShortcutGroup;
  readonly defaultBinding: string | null;
}

export type ShortcutScope =
  | "global"
  | "player"
  | "episode"
  | "calendar"
  | "settings"
  | "menu"
  | "system";

export const SHORTCUT_GROUPS = [
  "general",
  "playback",
  "conversation",
  "calendar",
  "system",
] as const;
export type ShortcutGroup = (typeof SHORTCUT_GROUPS)[number];

/** A page's own keys: only one page shows at a time. */
const PAGE_SCOPES: readonly ShortcutScope[] = ["episode", "calendar", "settings"];

/**
 * Whether two scopes can be on at once, so one chord cannot serve both. A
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

export const SHORTCUT_ACTIONS: Readonly<Record<ShortcutId, ShortcutAction>> = {
  "theme.toggle": {
    label: () => m.shortcut_toggle_theme(),
    keywords: ["theme", "dark", "light", "thème", "sombre", "clair"],
    scope: "global",
    group: "general",
    // A plain letter flipped the theme on any stray keypress.
    defaultBinding: "Mod+Shift+D",
  },
  "search.open": {
    label: () => m.shortcut_search(),
    keywords: ["search", "find", "rechercher", "chercher", "trouver"],
    scope: "global",
    group: "general",
    defaultBinding: "Mod+K",
  },
  "palette.open": {
    label: () => m.shortcut_command_palette(),
    keywords: ["command", "palette", "commande", "actions"],
    scope: "global",
    group: "general",
    defaultBinding: "Mod+Shift+P",
  },
  "agent.open": {
    label: () => m.shortcut_agent(),
    keywords: ["agent", "ask", "chat", "claude", "demander", "discussion"],
    scope: "global",
    group: "general",
    defaultBinding: "Mod+J",
  },
  "player.toggle": {
    label: () => m.shortcut_player_toggle(),
    keywords: ["play", "pause", "lecture", "lire"],
    scope: "player",
    group: "playback",
    defaultBinding: "Space",
  },
  "player.back": {
    label: () => m.shortcut_player_back(),
    keywords: ["back", "rewind", "reculer", "arrière"],
    scope: "player",
    group: "playback",
    defaultBinding: "ArrowLeft",
  },
  "player.forward": {
    label: () => m.shortcut_player_forward(),
    keywords: ["forward", "skip", "avancer", "avant"],
    scope: "player",
    group: "playback",
    defaultBinding: "ArrowRight",
  },
  "player.previous": {
    label: () => m.shortcut_player_previous(),
    keywords: ["previous", "sentence", "précédent", "phrase"],
    scope: "episode",
    group: "playback",
    defaultBinding: "ArrowUp",
  },
  "player.next": {
    label: () => m.shortcut_player_next(),
    keywords: ["next", "sentence", "suivant", "phrase"],
    scope: "episode",
    group: "playback",
    defaultBinding: "ArrowDown",
  },
  "settings.open": {
    label: () => m.shortcut_settings_open(),
    keywords: ["settings", "preferences", "réglages", "préférences"],
    scope: "menu",
    group: "general",
    defaultBinding: MAIN_SHORTCUT_DEFAULTS["settings.open"],
  },
  "settings.find": {
    label: () => m.shortcut_settings_find(),
    keywords: ["settings", "search", "réglages", "rechercher"],
    scope: "settings",
    group: "general",
    defaultBinding: "Mod+F",
  },
  "episode.transcript": {
    label: () => m.shortcut_episode_transcript(),
    keywords: ["transcript", "tab", "transcription", "onglet"],
    scope: "episode",
    group: "conversation",
    defaultBinding: "Mod+1",
  },
  "episode.summary": {
    label: () => m.shortcut_episode_summary(),
    keywords: ["summary", "tab", "résumé", "onglet"],
    scope: "episode",
    group: "conversation",
    defaultBinding: "Mod+2",
  },
  "episode.context": {
    label: () => m.shortcut_episode_context(),
    keywords: ["context", "tab", "contexte", "onglet"],
    scope: "episode",
    group: "conversation",
    defaultBinding: "Mod+3",
  },
  "calendar.previous": {
    label: () => m.shortcut_calendar_previous(),
    keywords: ["calendar", "previous", "calendrier", "précédent"],
    scope: "calendar",
    group: "calendar",
    defaultBinding: "ArrowLeft",
  },
  "calendar.next": {
    label: () => m.shortcut_calendar_next(),
    keywords: ["calendar", "next", "calendrier", "suivant"],
    scope: "calendar",
    group: "calendar",
    defaultBinding: "ArrowRight",
  },
  "calendar.zoomIn": {
    label: () => m.shortcut_calendar_zoom_in(),
    keywords: ["calendar", "zoom", "calendrier", "agrandir"],
    scope: "calendar",
    group: "calendar",
    defaultBinding: "Mod+=",
  },
  "calendar.zoomOut": {
    label: () => m.shortcut_calendar_zoom_out(),
    keywords: ["calendar", "zoom", "calendrier", "réduire"],
    scope: "calendar",
    group: "calendar",
    defaultBinding: "Mod+-",
  },
  "context.paste": {
    label: () => m.tray_paste(),
    keywords: ["clipboard", "paste", "context", "presse-papiers", "coller", "contexte"],
    scope: "system",
    group: "system",
    defaultBinding: MAIN_SHORTCUT_DEFAULTS["context.paste"],
  },
  "recent.keep": {
    label: () => m.tray_keep(),
    keywords: ["keep", "recent", "garder", "minutes"],
    scope: "system",
    group: "system",
    defaultBinding: MAIN_SHORTCUT_DEFAULTS["recent.keep"],
  },
};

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

export function isShortcutId(value: string): value is ShortcutId {
  return SHORTCUT_IDS.some((id) => id === value);
}

/** The canonical chord for a binding, or null when it is not a usable shortcut. */
export function normalizeBinding(binding: string, platform: ShortcutPlatform): HotkeyChord | null {
  if (!validateHotkey(binding).valid || !hasNonModifierKey(binding, platform)) return null;
  return normalizeHotkey(binding, platform);
}

export function resolveBindings(
  overrides: ShortcutOverrides,
  platform: ShortcutPlatform,
): ShortcutBindings {
  const entry = (id: ShortcutId): HotkeyChord | null => {
    const override = overrides[id];
    const binding = override === undefined ? SHORTCUT_ACTIONS[id].defaultBinding : override;
    return binding === null ? null : normalizeBinding(binding, platform);
  };
  return {
    "theme.toggle": entry("theme.toggle"),
    "search.open": entry("search.open"),
    "palette.open": entry("palette.open"),
    "agent.open": entry("agent.open"),
    "settings.open": entry("settings.open"),
    "settings.find": entry("settings.find"),
    "player.toggle": entry("player.toggle"),
    "player.back": entry("player.back"),
    "player.forward": entry("player.forward"),
    "player.previous": entry("player.previous"),
    "player.next": entry("player.next"),
    "episode.transcript": entry("episode.transcript"),
    "episode.summary": entry("episode.summary"),
    "episode.context": entry("episode.context"),
    "calendar.previous": entry("calendar.previous"),
    "calendar.next": entry("calendar.next"),
    "calendar.zoomIn": entry("calendar.zoomIn"),
    "calendar.zoomOut": entry("calendar.zoomOut"),
    "context.paste": entry("context.paste"),
    "recent.keep": entry("recent.keep"),
  };
}

export interface ShortcutConflict {
  readonly binding: HotkeyChord;
  readonly ids: readonly ShortcutId[];
}

/**
 * Bindings two actions share where both can be on at once (scopesOverlap).
 * `Mod+K` and `Meta+K` are the same chord on a Mac.
 */
export function findConflicts(bindings: ShortcutBindings): ShortcutConflict[] {
  const byBinding = new Map<HotkeyChord, ShortcutId[]>();
  for (const id of SHORTCUT_IDS) {
    const binding = bindings[id];
    if (binding === null) continue;
    byBinding.set(binding, [...(byBinding.get(binding) ?? []), id]);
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
  | { readonly ok: false; readonly reason: "invalid" }
  | { readonly ok: false; readonly reason: "conflict"; readonly conflictsWith: ShortcutId };

/** Binds `id` to `binding` (null unbinds it), refusing invalid and conflicting bindings. */
export function rebind(
  overrides: ShortcutOverrides,
  id: ShortcutId,
  binding: string | null,
  platform: ShortcutPlatform,
): RebindResult {
  if (binding !== null && normalizeBinding(binding, platform) === null)
    return { ok: false, reason: "invalid" };
  const next: ShortcutOverrides = { ...overrides, [id]: binding };
  const conflict = findConflicts(resolveBindings(next, platform)).find((found) =>
    found.ids.includes(id),
  );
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
  for (const conflict of findConflicts(resolveBindings(overrides, platform))) {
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
