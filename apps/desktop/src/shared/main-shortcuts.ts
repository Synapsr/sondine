// The shortcuts main owns (Settings ▸ Raccourcis): the menu's « Réglages »,
// and the two that work anywhere on the Mac, registered by main even with no
// window open. Their defaults live here, for main and the window's registry
// (renderer/shortcuts/registry.ts) alike; the user's choices come from core
// (`shortcuts.get`), the one place both read.

export const MAIN_SHORTCUT_DEFAULTS = {
  "settings.open": "Mod+,",
  "context.paste": "Control+Alt+Mod+V",
  "recent.keep": "Control+Alt+Mod+K",
} as const;

export type MainShortcutId = keyof typeof MAIN_SHORTCUT_DEFAULTS;

/** Electron accelerators for main's shortcuts; null for one the user unbound or left unusable. */
export interface MainAccelerators {
  readonly settings: string | null;
  readonly paste: string | null;
  readonly keep: string | null;
}

const MODIFIERS: Readonly<Record<string, string>> = {
  mod: "CommandOrControl",
  meta: "Command",
  cmd: "Command",
  command: "Command",
  control: "Control",
  ctrl: "Control",
  alt: "Alt",
  option: "Alt",
  shift: "Shift",
};

const KEYS: Readonly<Record<string, string>> = {
  arrowleft: "Left",
  arrowright: "Right",
  arrowup: "Up",
  arrowdown: "Down",
  space: "Space",
  escape: "Escape",
  enter: "Return",
  backspace: "Backspace",
  delete: "Delete",
  tab: "Tab",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
};

/**
 * A binding in TanStack Hotkeys' spelling (« Mod+Shift+K », « Meta+, ») as
 * an Electron accelerator (« CommandOrControl+Shift+K »); null when it has no
 * key of its own or one Electron cannot name.
 */
export function toAccelerator(binding: string): string | null {
  const parts = binding.split("+").filter((part) => part !== "");
  // « Mod++ »: the plus key itself.
  if (binding.endsWith("++")) parts.push("Plus");
  const modifiers: string[] = [];
  let key: string | null = null;
  for (const part of parts) {
    const lower = part.toLowerCase();
    const modifier = MODIFIERS[lower];
    if (modifier !== undefined) {
      if (!modifiers.includes(modifier)) modifiers.push(modifier);
      continue;
    }
    if (key !== null) return null;
    key =
      KEYS[lower] ??
      (/^f([1-9]|1[0-9]|2[0-4])$/.test(lower) ? part.toUpperCase() : null) ??
      (part.length === 1 ? part.toUpperCase() : part === "Plus" ? "Plus" : null);
    if (key === null) return null;
  }
  return key === null ? null : [...modifiers, key].join("+");
}

/** Main's accelerators from the user's overrides: a missing override keeps the default. */
export function mainAccelerators(
  overrides: Readonly<Record<string, string | null | undefined>>,
): MainAccelerators {
  const accelerator = (id: MainShortcutId): string | null => {
    const override = overrides[id];
    const binding = override === undefined ? MAIN_SHORTCUT_DEFAULTS[id] : override;
    return binding === null ? null : toAccelerator(binding);
  };
  return {
    settings: accelerator("settings.open"),
    paste: accelerator("context.paste"),
    keep: accelerator("recent.keep"),
  };
}
