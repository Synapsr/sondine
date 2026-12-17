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
import type { HotkeyChord } from "@tanstack/react-hotkeys";
import {
  displayBinding,
  moveLegacyOverrides,
  parseOverrides,
  rebind,
  resetOne,
  resolveAliases,
  resolveBindings,
  SHORTCUT_ACTIONS,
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
// work from any app). Saves go one after the other, each from the latest
// choices, so two quick changes never undo each other. An older version's
// choices, in the window's storage, move to core once; that copy goes only
// once core kept them. A page's keys, while its page shows, win over the
// player's on the same chord (the calendar's ← and →).

interface ShortcutsContextValue {
  readonly platform: ShortcutPlatform;
  readonly bindings: ShortcutBindings;
  /** A default's second key (⌘+ with ⌘=), while the person keeps the default. */
  readonly aliases: Readonly<Partial<Record<ShortcutId, HotkeyChord>>>;
  readonly overrides: ShortcutOverrides;
  rebind(id: ShortcutId, binding: string | null): RebindResult;
  /** Puts the default back, unless another action holds that key now. */
  reset(id: ShortcutId): RebindResult;
  /** Every default back: they never clash among themselves. */
  resetAll(): void;
  /** The page's actions mounted now: the player's on the same chord stand aside. */
  readonly pageActive: ReadonlySet<ShortcutId>;
  setPageActive(id: ShortcutId, on: boolean): void;
  /** How many open views take the player's keys (an annotation's keyframe opened large). */
  readonly playerKeysTaken: number;
  takePlayerKeys(on: boolean): void;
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
  const key = useMemo(() => orpc.shortcuts.get.queryKey(), []);
  const stored = useQuery(orpc.shortcuts.get.queryOptions());
  const save = useMutation(
    orpc.shortcuts.set.mutationOptions({
      // One save at a time, in the order made; a failed one is tried again.
      scope: { id: "shortcuts" },
      retry: 2,
      onSuccess: () => window.sondine?.shortcutsChanged(),
      // Core refused or could not keep them: what it has is the truth.
      onError: () => void queryClient.invalidateQueries({ queryKey: key }),
    }),
  );
  const overrides = useMemo(
    () => (stored.data === undefined ? {} : parseOverrides(stored.data, platform).overrides),
    [stored.data, platform],
  );
  const { mutate, mutateAsync } = save;
  /** The choices as last made, even when the window has not drawn them yet. */
  const latest = useCallback(
    (): ShortcutOverrides =>
      parseOverrides(queryClient.getQueryData(key) ?? {}, platform).overrides,
    [queryClient, key, platform],
  );
  const commit = useCallback(
    (next: ShortcutOverrides) => {
      queryClient.setQueryData(key, { ...next });
      mutate({ overrides: { ...next } });
    },
    [mutate, queryClient, key],
  );
  // An older version kept them in the window's storage: once core has none, they move there.
  const moved = useRef(false);
  useEffect(() => {
    if (moved.current || stored.data === undefined) return;
    moved.current = true;
    try {
      void moveLegacyOverrides(stored.data, window.localStorage, platform, async (old) => {
        queryClient.setQueryData(key, { ...old });
        await mutateAsync({ overrides: { ...old } });
      }).catch(() => {
        // Not kept: the window's copy stays, for the next launch.
      });
    } catch {
      // No storage: nothing to move.
    }
  }, [stored.data, platform, mutateAsync, queryClient, key]);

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

  const [playerKeysTaken, setPlayerKeysTaken] = useState(0);
  const takePlayerKeys = useCallback((on: boolean) => {
    setPlayerKeysTaken((count) => Math.max(0, count + (on ? 1 : -1)));
  }, []);

  const value = useMemo<ShortcutsContextValue>(
    () => ({
      platform,
      bindings: resolveBindings(overrides, platform),
      aliases: resolveAliases(overrides, platform),
      overrides,
      rebind(id, binding) {
        const result = rebind(latest(), id, binding, platform);
        if (result.ok) commit(result.overrides);
        return result;
      },
      reset(id) {
        const result = resetOne(latest(), id, platform);
        if (result.ok) commit(result.overrides);
        return result;
      },
      resetAll: () => commit({}),
      pageActive,
      setPageActive,
      playerKeysTaken,
      takePlayerKeys,
    }),
    [
      overrides,
      platform,
      commit,
      latest,
      pageActive,
      setPageActive,
      playerKeysTaken,
      takePlayerKeys,
    ],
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
 * Whether an action stands aside: a player's key while a view takes the
 * player's keys (an annotation's keyframe opened large), or on the chord of
 * a page's action that is on.
 */
export function standsAside(input: {
  readonly scope: string;
  readonly binding: string | null;
  readonly pageActive: ReadonlySet<ShortcutId>;
  readonly bindings: Readonly<Record<ShortcutId, string | null>>;
  readonly aliases: Readonly<Partial<Record<ShortcutId, string | null>>>;
  readonly playerKeysTaken: number;
}): boolean {
  const { scope, binding, pageActive, bindings, aliases, playerKeysTaken } = input;
  if (scope !== "player" || binding === null) return false;
  return (
    playerKeysTaken > 0 ||
    [...pageActive].some((other) => bindings[other] === binding || aliases[other] === binding)
  );
}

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
  const { bindings, aliases, pageActive, setPageActive, playerKeysTaken } = useShortcuts();
  const scope = SHORTCUT_ACTIONS[id].scope;
  const binding = bindings[id];
  const alias = aliases[id] ?? null;
  useEffect(() => {
    if (!PAGE_SCOPES.has(scope) || !enabled) return;
    setPageActive(id, true);
    return () => setPageActive(id, false);
  }, [id, scope, enabled, setPageActive]);
  const shadowed = standsAside({ scope, binding, pageActive, bindings, aliases, playerKeysTaken });
  const run = (event: KeyboardEvent) => {
    // Keys typed in Graphical's development editor stay the editor's.
    if (isEditorInteraction(event)) return;
    event.preventDefault();
    handler();
  };
  // Two actions on one chord in scopes that never meet (a page's and the player's)
  // are the registry's to settle, not a mistake.
  const options = {
    preventDefault: false,
    enabled: enabled && !shadowed,
    conflictBehavior: "allow",
  } as const;
  useHotkey(binding, run, options);
  useHotkey(alias, run, { ...options, enabled: options.enabled && alias !== null });
}

/**
 * While `active`, the player's keys stand aside (← → would seek): a view that
 * reads them itself, such as an annotation's keyframe opened large.
 */
export function useTakePlayerKeys(active: boolean): void {
  // Without a provider (a specimen, a test), there are no player keys to take.
  const takePlayerKeys = use(ShortcutsContext)?.takePlayerKeys;
  useEffect(() => {
    if (!active || takePlayerKeys === undefined) return;
    takePlayerKeys(true);
    return () => takePlayerKeys(false);
  }, [active, takePlayerKeys]);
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
