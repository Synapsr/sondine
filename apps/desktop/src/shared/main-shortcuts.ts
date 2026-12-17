import {
  bindingProblem,
  overridesProblem,
  parseBinding,
  SHORTCUT_RULES,
  type ShortcutId,
} from "./shortcut-rules";

// The shortcuts main owns (Settings ▸ Raccourcis): the menu's « Réglages »,
// the two that work anywhere on the Mac, registered by main even with no
// window open, and the annotation key, which main hands to sondine-annotate
// during a recorded call (ADR 065). The user's choices come from core
// (`shortcuts.get`), the one place main and the window read; main checks them
// again before it registers anything (shortcut-rules.ts), so a key core
// should never have kept is never taken from the other apps.

type MainShortcutId = Extract<
  ShortcutId,
  "settings.open" | "context.paste" | "recent.keep" | "annotation.start"
>;

/** Electron accelerators for main's shortcuts; null for one the user unbound. */
export interface MainAccelerators {
  readonly settings: string | null;
  readonly paste: string | null;
  readonly keep: string | null;
}

const KEYS: Readonly<Record<string, string>> = {
  ArrowLeft: "Left",
  ArrowRight: "Right",
  ArrowUp: "Up",
  ArrowDown: "Down",
  Enter: "Return",
  "+": "Plus",
};

/**
 * A binding (« Mod+Shift+K », « Meta+, ») as an Electron accelerator
 * (« CommandOrControl+Shift+K »); null when it is not a binding.
 */
export function toAccelerator(binding: string): string | null {
  const parsed = parseBinding(binding);
  if (parsed === null) return null;
  // « Mod » is ⌘ on a Mac and Ctrl elsewhere, as CommandOrControl is.
  const hasMod = /(^|\+)mod\+/i.test(binding);
  return [
    parsed.control && "Control",
    parsed.alt && "Alt",
    parsed.shift && "Shift",
    parsed.meta && (hasMod ? "CommandOrControl" : "Command"),
    KEYS[parsed.key] ?? parsed.key,
  ]
    .filter((part) => part !== false)
    .join("+");
}

/**
 * The binding main uses for `id`: a missing choice keeps the default; a set
 * of choices core should have refused, or a choice main may not use, gives
 * the default back; null for one the user unbound.
 */
function chosenBinding(
  overrides: Readonly<Record<string, string | null>>,
  id: MainShortcutId,
): string | null {
  const override = overridesProblem(overrides) === null ? overrides[id] : undefined;
  return override === undefined || (override !== null && bindingProblem(id, override) !== null)
    ? SHORTCUT_RULES[id].defaultBinding
    : override;
}

/** Main's accelerators from the user's choices (`chosenBinding`). */
export function mainAccelerators(
  overrides: Readonly<Record<string, string | null>>,
): MainAccelerators {
  const accelerator = (id: MainShortcutId): string | null => {
    const binding = chosenBinding(overrides, id);
    return binding === null ? null : toAccelerator(binding);
  };
  return {
    settings: accelerator("settings.open"),
    paste: accelerator("context.paste"),
    keep: accelerator("recent.keep"),
  };
}

/**
 * The annotation key as sondine-annotate reads it (« Control+Alt+Mod+A »:
 * Mod is ⌘, the last part the character the key types), from the user's
 * choices (`chosenBinding`); null when the user unbound it.
 */
export function annotateShortcut(
  overrides: Readonly<Record<string, string | null>>,
): string | null {
  const binding = chosenBinding(overrides, "annotation.start");
  const parsed = binding === null ? null : parseBinding(binding);
  if (parsed === null) return null;
  return [
    parsed.control && "Control",
    parsed.alt && "Alt",
    parsed.shift && "Shift",
    parsed.meta && "Mod",
    parsed.key,
  ]
    .filter((part) => part !== false)
    .join("+");
}
