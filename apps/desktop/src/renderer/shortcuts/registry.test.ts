import { matchesKeyboardEvent } from "@tanstack/react-hotkeys";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  bindingFromPress,
  displayBinding,
  findConflicts,
  legacyOverrides,
  moveLegacyOverrides,
  normalizeBinding,
  parseOverrides,
  rebind,
  resetBinding,
  resetOne,
  resolveAliases,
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
    removeItem: (key: string) => void items.delete(key),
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
      "annotation.start": "Control+Alt+Meta+A",
    });
    expect(findConflicts(resolveBindings({}, "mac"))).toEqual([]);
  });

  it("keeps the annotation key apart from ⌃⌥⌘V, and on a key that types a character", () => {
    expect(rebind({}, "annotation.start", "Control+Alt+Meta+V", "mac")).toEqual({
      ok: false,
      reason: "conflict",
      conflictsWith: "context.paste",
    });
    expect(rebind({}, "annotation.start", "Control+Alt+Meta+F5", "mac")).toEqual({
      ok: false,
      reason: "needs-character",
    });
    expect(rebind({}, "annotation.start", "Control+Alt+Meta+N", "mac")).toMatchObject({
      ok: true,
    });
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
    // The plus key is written « Mod++ »; « Mod+ » has no key.
    expect(rebind({}, "theme.toggle", "Mod+", "mac")).toEqual({ ok: false, reason: "invalid" });
    expect(rebind({}, "theme.toggle", "Mod++", "mac")).toEqual({
      ok: false,
      reason: "conflict",
      conflictsWith: "calendar.zoomIn",
    });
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

// Node has no KeyboardEvent: one with what the recorder and the matcher read.
class TestKeyboardEvent extends Event {
  key = "";
  code = "";
  metaKey = false;
  ctrlKey = false;
  altKey = false;
  shiftKey = false;
  location = 0;
  isComposing = false;
  constructor(type: string, init: Partial<Record<string, string | boolean>> = {}) {
    super(type);
    Object.assign(this, init);
  }
  getModifierState() {
    return false;
  }
}
beforeAll(() => vi.stubGlobal("KeyboardEvent", TestKeyboardEvent));

const press = (
  key: string,
  code: string,
  mods: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey", boolean>> = {},
) => new KeyboardEvent("keydown", { key, code, ...mods });

/** What the recorder keeps, checked against the matcher on the same press. */
function recorded(event: KeyboardEvent): string | null {
  const binding = bindingFromPress(event, "mac");
  if (binding !== null) expect(matchesKeyboardEvent(event, binding, "mac")).toBe(true);
  return binding;
}

describe("a key recorded in Settings", () => {
  it("is kept as it reads on the keyboard, never as its place", () => {
    expect(recorded(press("l", "KeyL", { metaKey: true }))).toBe("Mod+L");
    expect(recorded(press("K", "KeyK", { metaKey: true, shiftKey: true }))).toBe("Mod+Shift+K");
    // A French keyboard: ⌘A is on the American Q.
    expect(recorded(press("a", "KeyQ", { metaKey: true }))).toBe("Mod+A");
    expect(recorded(press("ArrowLeft", "ArrowLeft"))).toBe("ArrowLeft");
    expect(recorded(press(" ", "Space"))).toBe("Space");
    expect(recorded(press("Meta", "MetaLeft", { metaKey: true }))).toBeNull();
  });

  it("takes ⇧ with the character it made: ⌘⇧= is ⌘+", () => {
    expect(recorded(press("+", "Equal", { metaKey: true, shiftKey: true }))).toBe("Mod++");
    expect(recorded(press("=", "Equal", { metaKey: true }))).toBe("Mod+=");
  });

  it("keeps a symbol ⌥ typed as the symbol, so the key fires", () => {
    // ⌥L types « @ » on a French Mac keyboard: « Alt+L » would never fire.
    expect(recorded(press("@", "KeyL", { altKey: true }))).toBe("Alt+@");
    expect(recorded(press("@", "Digit2", { altKey: true, shiftKey: true }))).toBe("Alt+@");
  });

  it("names the key by its place when ⌥ typed another character", () => {
    expect(recorded(press("√", "KeyV", { metaKey: true, ctrlKey: true, altKey: true }))).toBe(
      "Control+Alt+Meta+V",
    );
  });

  it("works for main's keys: the accelerator follows", () => {
    const binding = recorded(press("l", "KeyL", { metaKey: true }));
    expect(rebind({}, "settings.open", binding, "mac")).toMatchObject({
      ok: true,
      overrides: { "settings.open": "Mod+L" },
    });
  });

  it("clashes with the same key written by hand, and gives way to a page", () => {
    const commandK = recorded(press("k", "KeyK", { metaKey: true }));
    expect(rebind({}, "theme.toggle", commandK, "mac")).toEqual({
      ok: false,
      reason: "conflict",
      conflictsWith: "search.open",
    });
    // ← for the player, on the calendar: the calendar's ← wins there, no clash.
    const left = recorded(press("ArrowLeft", "ArrowLeft"));
    expect(rebind({}, "player.forward", left, "mac")).toEqual({
      ok: false,
      reason: "conflict",
      conflictsWith: "player.back",
    });
    expect(rebind({ "player.back": null }, "player.forward", left, "mac")).toMatchObject({
      ok: true,
    });
  });

  it("refuses the Mac's keys and a plain key from any app", () => {
    const commandQ = recorded(press("q", "KeyQ", { metaKey: true }));
    expect(rebind({}, "theme.toggle", commandQ, "mac")).toEqual({ ok: false, reason: "reserved" });
    const plainA = recorded(press("a", "KeyA"));
    expect(rebind({}, "context.paste", plainA, "mac")).toEqual({
      ok: false,
      reason: "needs-modifier",
    });
  });
});

describe("the calendar's zoom", () => {
  it("answers ⌘= and ⌘+ by default, and only the person's key once changed", () => {
    expect(resolveAliases({}, "mac")).toEqual({ "calendar.zoomIn": "Mod++" });
    expect(resolveAliases({ "calendar.zoomIn": "Mod+I" }, "mac")).toEqual({});
  });
});

describe("an older version's choices", () => {
  it("read a key's place as the key there", () => {
    expect(parseOverrides({ "agent.open": "Mod+[KeyL]" }, "mac").overrides).toEqual({
      "agent.open": "Mod+L",
    });
    // ⌘K recorded by its place for the theme clashed with the search: dropped.
    expect(parseOverrides({ "theme.toggle": "Mod+[KeyK]" }, "mac")).toEqual({
      overrides: {},
      dropped: ["theme.toggle"],
    });
  });

  it("leave the window only once core kept them, and stay when it did not", async () => {
    const old = JSON.stringify({ "agent.open": "Mod+L" });
    const failing = memoryStorage({ [SHORTCUTS_STORAGE_KEY]: old });
    await expect(
      moveLegacyOverrides({}, failing, "mac", () => Promise.reject(new Error("core away"))),
    ).rejects.toThrow("core away");
    expect(failing.items.get(SHORTCUTS_STORAGE_KEY)).toBe(old);

    const saved: unknown[] = [];
    const working = memoryStorage({ [SHORTCUTS_STORAGE_KEY]: old });
    await moveLegacyOverrides({}, working, "mac", async (overrides) => void saved.push(overrides));
    expect(saved).toEqual([{ "agent.open": "Mod+L" }]);
    expect(working.items.has(SHORTCUTS_STORAGE_KEY)).toBe(false);

    // Core has choices already: the window's copy goes, unsaved.
    const stale = memoryStorage({ [SHORTCUTS_STORAGE_KEY]: old });
    await moveLegacyOverrides({ "theme.toggle": null }, stale, "mac", () =>
      Promise.reject(new Error("never asked")),
    );
    expect(stale.items.has(SHORTCUTS_STORAGE_KEY)).toBe(false);
  });
});

describe("putting a default back", () => {
  it("is refused while another action holds the default, and says which", () => {
    let overrides = {};
    for (const [id, binding] of [
      ["search.open", "Mod+L"],
      ["theme.toggle", "Mod+K"],
    ] as const) {
      const result = rebind(overrides, id, binding, "mac");
      if (!result.ok) throw new Error(result.reason);
      overrides = result.overrides;
    }
    expect(resetOne(overrides, "search.open", "mac")).toEqual({
      ok: false,
      reason: "conflict",
      conflictsWith: "theme.toggle",
    });
    expect(resetOne(overrides, "theme.toggle", "mac")).toMatchObject({
      ok: true,
      overrides: { "search.open": "Mod+L" },
    });
    // Every default back at once never clashes.
    expect(findConflicts(resolveBindings({}, "mac"), resolveAliases({}, "mac"))).toEqual([]);
  });
});
