import { useHotkey } from "@tanstack/react-hotkeys";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { orpc } from "../core/orpc";
import { isEditorInteraction } from "../graphical/interaction-boundary";
import {
  displayBinding,
  legacyOverrides,
  parseOverrides,
  rebind,
  resetBinding,
  resolveBindings,
  SHORTCUT_ACTIONS,
  SHORTCUTS_STORAGE_KEY,
  type RebindResult,
  type ShortcutBindings,
  type ShortcutId,
  type ShortcutOverrides,
  type ShortcutPlatform,
} from "./registry";

// React side of the shortcut registry: holds the user's overrides, kept by
// core (`shortcuts.get` and `set`: one source for the window and main, which
// survives updates and goes with a backup), and registers hotkeys through
// TanStack Hotkeys. Components never call TanStack Hotkeys directly. After a
// change, main is told to read them again (its menu and the shortcuts that
// work from any app). An older version's choices, in the window's storage,
// move to core once. A page's keys, while its page shows, win over the
// player's on the same chord (the calendar's ← and →).

interface ShortcutsContextValue {
  readonly platform: ShortcutPlatform;
  readonly bindings: ShortcutBindings;
  readonly overrides: ShortcutOverrides;
  rebind(id: ShortcutId, binding: string | null): RebindResult;
  reset(id: ShortcutId): void;
  resetAll(): void;
  /** The page's actions mounted now: the player's on the same chord stand aside. */
  readonly pageActive: ReadonlySet<ShortcutId>;
  setPageActive(id: ShortcutId, on: boolean): void;
}

const ShortcutsContext = createContext<ShortcutsContextValue | null>(null);

export function shortcutPlatform(platform: string): ShortcutPlatform {
  if (platform === "darwin") return "mac";
  return platform === "win32" ? "windows" : "linux";
}

export function ShortcutsProvider({
  platform,
  children,
}: {
  platform: ShortcutPlatform;
  children: ReactNode;
}) {
  const queryClient = useQueryClient();
  const stored = useQuery(orpc.shortcuts.get.queryOptions());
  const save = useMutation(
    orpc.shortcuts.set.mutationOptions({
      onSuccess: (next) => {
        queryClient.setQueryData(orpc.shortcuts.get.queryKey(), next);
        window.sondine?.shortcutsChanged();
      },
    }),
  );
  const overrides = useMemo(
    () => (stored.data === undefined ? {} : parseOverrides(stored.data, platform).overrides),
    [stored.data, platform],
  );
  const { mutate } = save;
  const commit = useCallback(
    (next: ShortcutOverrides) => {
      queryClient.setQueryData(orpc.shortcuts.get.queryKey(), { ...next });
      mutate({ overrides: { ...next } });
    },
    [mutate, queryClient],
  );
  // An older version kept them in the window's storage: once core has none, they move there.
  const moved = useRef(false);
  useEffect(() => {
    if (moved.current || stored.data === undefined) return;
    moved.current = true;
    try {
      const old = legacyOverrides(window.localStorage, platform);
      if (Object.keys(stored.data).length === 0 && Object.keys(old).length > 0) commit(old);
      window.localStorage.removeItem(SHORTCUTS_STORAGE_KEY);
    } catch {
      // No storage: nothing to move.
    }
  }, [stored.data, platform, commit]);

  const [pageActive, setPageActiveState] = useState<ReadonlySet<ShortcutId>>(() => new Set());
  const setPageActive = useCallback((id: ShortcutId, on: boolean) => {
    setPageActiveState((current) => {
      if (current.has(id) === on) return current;
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const value = useMemo<ShortcutsContextValue>(
    () => ({
      platform,
      bindings: resolveBindings(overrides, platform),
      overrides,
      rebind(id, binding) {
        const result = rebind(overrides, id, binding, platform);
        if (result.ok) commit(result.overrides);
        return result;
      },
      reset: (id) => commit(resetBinding(overrides, id)),
      resetAll: () => commit({}),
      pageActive,
      setPageActive,
    }),
    [overrides, platform, commit, pageActive, setPageActive],
  );

  return <ShortcutsContext value={value}>{children}</ShortcutsContext>;
}

export function useShortcuts(): ShortcutsContextValue {
  const value = use(ShortcutsContext);
  if (value === null) throw new Error("useShortcuts needs a ShortcutsProvider");
  return value;
}

const PAGE_SCOPES = new Set(["episode", "calendar", "settings"]);

/**
 * Runs `handler` on the action's current binding; nothing while it is
 * unbound or `enabled` is false (an action outside its scope). A page's
 * action marks itself on while mounted; the player's stand aside on the
 * chord of one that is.
 */
export function useShortcut(
  id: ShortcutId,
  handler: () => void,
  { enabled = true }: { enabled?: boolean } = {},
): void {
  const { bindings, pageActive, setPageActive } = useShortcuts();
  const scope = SHORTCUT_ACTIONS[id].scope;
  const binding = bindings[id];
  useEffect(() => {
    if (!PAGE_SCOPES.has(scope) || !enabled) return;
    setPageActive(id, true);
    return () => setPageActive(id, false);
  }, [id, scope, enabled, setPageActive]);
  const shadowed =
    scope === "player" &&
    binding !== null &&
    [...pageActive].some((other) => bindings[other] === binding);
  useHotkey(
    binding,
    (event) => {
      // Keys typed in Graphical's development editor stay the editor's.
      if (isEditorInteraction(event)) return;
      event.preventDefault();
      handler();
    },
    // Two actions on one chord in scopes that never meet (a page's and the player's)
    // are the registry's to settle, not a mistake.
    { preventDefault: false, enabled: enabled && !shadowed, conflictBehavior: "allow" },
  );
}

/** The binding as shown to the user, for example "⌘ K"; null while unbound. */
export function useShortcutLabel(id: ShortcutId): string | null {
  const { bindings, platform } = useShortcuts();
  const binding = bindings[id];
  return binding === null ? null : displayBinding(binding, platform);
}

/** The settings' shortcut as shown: main's menu item, as the user set it (Settings ▸ Raccourcis). */
export function useSettingsShortcutLabel(): string | null {
  return useShortcutLabel("settings.open");
}
