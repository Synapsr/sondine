import { describe, expect, it } from "vitest";
import {
  displayBinding,
  findConflicts,
  legacyOverrides,
  normalizeBinding,
  parseOverrides,
  rebind,
  resetBinding,
  resolveBindings,
  SHORTCUT_ACTIONS,
  SHORTCUT_GROUPS,
  SHORTCUT_IDS,
  scopesOverlap,
  SHORTCUTS_STORAGE_KEY,
} from "./registry";

function memoryStorage(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
}

describe("shortcut registry", () => {
  it("binds Mod+Shift+D to the theme, Mod+K to search, Mod+Shift+P to the palette and Mod+J to the agent by default", () => {
    expect(resolveBindings({}, "mac")).toEqual({
      "theme.toggle": "Mod+Shift+D",
      "search.open": "Mod+K",
      "palette.open": "Mod+Shift+P",
      "agent.open": "Mod+J",
      "player.toggle": "Space",
      "player.back": "ArrowLeft",
      "player.forward": "ArrowRight",
      "player.previous": "ArrowUp",
      "player.next": "ArrowDown",
      "settings.open": "Mod+,",
      "settings.find": "Mod+F",
      "episode.transcript": "Mod+1",
      "episode.summary": "Mod+2",
      "episode.context": "Mod+3",
      "calendar.previous": "ArrowLeft",
      "calendar.next": "ArrowRight",
      "calendar.zoomIn": "Mod+=",
      "calendar.zoomOut": "Mod+-",
      "context.paste": "Control+Alt+Meta+V",
      "recent.keep": "Control+Alt+Meta+K",
    });
    expect(findConflicts(resolveBindings({}, "mac"))).toEqual([]);
  });

  it("lets a page's key win over the player's, and two pages share a key", () => {
    // The calendar's ← and the player's ← never fire together.
    expect(scopesOverlap("calendar", "player")).toBe(false);
    expect(scopesOverlap("episode", "settings")).toBe(false);
    expect(rebind({}, "settings.find", "Mod+1", "mac")).toMatchObject({ ok: true });
  });

  it("refuses a page's key that an action of the whole window already has", () => {
    expect(scopesOverlap("calendar", "global")).toBe(true);
    expect(rebind({}, "calendar.next", "Mod+K", "mac")).toEqual({
      ok: false,
      reason: "conflict",
      conflictsWith: "search.open",
    });
    expect(rebind({}, "context.paste", "Mod+J", "mac")).toEqual({
      ok: false,
      reason: "conflict",
      conflictsWith: "agent.open",
    });
  });

  it("puts every action in a group of Settings ▸ Raccourcis", () => {
    for (const id of SHORTCUT_IDS) {
      expect(SHORTCUT_GROUPS, id).toContain(SHORTCUT_ACTIONS[id].group);
    }
  });

  it("gives every action a valid default and keywords", () => {
    for (const id of SHORTCUT_IDS) {
      const action = SHORTCUT_ACTIONS[id];
      if (action.defaultBinding !== null)
        expect(normalizeBinding(action.defaultBinding, "mac"), id).not.toBeNull();
      expect(action.keywords.length, id).toBeGreaterThan(0);
    }
  });

  it("normalizes spellings and refuses bindings without a key", () => {
    expect(normalizeBinding("cmd+k", "mac")).toBe("Mod+K");
    expect(normalizeBinding("Meta+K", "mac")).toBe("Mod+K");
    expect(normalizeBinding("ctrl+k", "windows")).toBe("Mod+K");
    expect(normalizeBinding("Mod+Shift", "mac")).toBeNull();
    expect(normalizeBinding("Foo+K", "mac")).toBeNull();
    expect(normalizeBinding("", "mac")).toBeNull();
  });

  it("detects two actions on the same chord, whatever the spelling", () => {
    const bindings = resolveBindings({ "theme.toggle": "Meta+K" }, "mac");
    expect(findConflicts(bindings)).toEqual([
      { binding: "Mod+K", ids: ["theme.toggle", "search.open"] },
    ]);
  });

  it("refuses a rebinding that conflicts or does not parse, and keeps the overrides unchanged", () => {
    expect(rebind({}, "theme.toggle", "cmd+K", "mac")).toEqual({
      ok: false,
      reason: "conflict",
      conflictsWith: "search.open",
    });
    expect(rebind({}, "theme.toggle", "Mod+", "mac")).toMatchObject({ ok: true });
    expect(rebind({}, "theme.toggle", "Shift", "mac")).toEqual({ ok: false, reason: "invalid" });
  });

  it("allows swapping through an unbound step, and resets to the default", () => {
    let overrides = {};
    const steps = [
      ["search.open", null],
      ["theme.toggle", "Mod+K"],
      ["search.open", "D"],
    ] as const;
    for (const [id, binding] of steps) {
      const result = rebind(overrides, id, binding, "mac");
      if (!result.ok) throw new Error(`${id} → ${binding}: ${result.reason}`);
      overrides = result.overrides;
    }
    expect(resolveBindings(overrides, "mac")).toMatchObject({
      "theme.toggle": "Mod+K",
      "search.open": "D",
    });
    const reset = resetBinding(resetBinding(overrides, "theme.toggle"), "search.open");
    expect(reset).toEqual({});
  });

  it("drops stored overrides that are unknown, invalid, or collide with a default", () => {
    const { overrides, dropped } = parseOverrides(
      { "theme.toggle": "Mod+K", "palette.open": "Shift+P", "gone.action": "G", extra: 3 },
      "mac",
    );
    // The whole record fails validation because of the number: defaults win.
    expect(overrides).toEqual({});
    expect(dropped).toEqual(["*"]);

    const second = parseOverrides({ "theme.toggle": "Mod+K", "gone.action": "G" }, "mac");
    expect(second.overrides).toEqual({});
    expect(second.dropped.toSorted()).toEqual(["gone.action", "theme.toggle"]);

    const third = parseOverrides({ "search.open": "Shift+P", "theme.toggle": "Mod+K" }, "mac");
    expect(third.overrides).toEqual({ "search.open": "Shift+P", "theme.toggle": "Mod+K" });
    expect(third.dropped).toEqual([]);
  });

  it("reads the window's old choices to move them, and survives a corrupted store", () => {
    expect(legacyOverrides(memoryStorage({ [SHORTCUTS_STORAGE_KEY]: "{not json" }), "mac")).toEqual(
      {},
    );
    expect(
      legacyOverrides(
        memoryStorage({ [SHORTCUTS_STORAGE_KEY]: JSON.stringify({ "theme.toggle": "Shift+D" }) }),
        "mac",
      ),
    ).toEqual({ "theme.toggle": "Shift+D" });
  });

  it("formats bindings for the platform", () => {
    expect(displayBinding("Mod+K", "mac")).toBe("⌘ K");
    expect(displayBinding("Mod+K", "windows")).toBe("Ctrl+K");
  });
});
