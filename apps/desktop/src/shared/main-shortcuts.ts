import {
  bindingProblem,
  overridesProblem,
  parseBinding,
  SHORTCUT_RULES,
  type ShortcutId,
} from "./shortcut-rules";

// The shortcuts main owns (Settings ▸ Raccourcis): the menu's « Réglages »,
// and the two that work anywhere on the Mac, registered by main even with no
// window open. The user's choices come from core (`shortcuts.get`), the one
// place main and the window read; main checks them again before it registers
// anything (shortcut-rules.ts), so a key core should never have kept is never
// taken from the other apps.

type MainShortcutId = Extract<ShortcutId, "settings.open" | "context.paste" | "recent.keep">;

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
 * Main's accelerators from the user's choices: a missing choice keeps the
 * default; a set of choices core should have refused, or a choice main may
 * not register, gives the default back.
 */
export function mainAccelerators(
  overrides: Readonly<Record<string, string | null>>,
): MainAccelerators {
  const trusted = overridesProblem(overrides) === null;
  const accelerator = (id: MainShortcutId): string | null => {
    const override = trusted ? overrides[id] : undefined;
    const fallback = SHORTCUT_RULES[id].defaultBinding;
    const binding =
      override === undefined || (override !== null && bindingProblem(id, override) !== null)
        ? fallback
        : override;
    return binding === null ? null : toAccelerator(binding);
  };
  return {
    settings: accelerator("settings.open"),
    paste: accelerator("context.paste"),
    keep: accelerator("recent.keep"),
  };
}
